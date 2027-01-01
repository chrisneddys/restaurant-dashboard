"""Nightly integration glue for the evaluator + consistency check.

Two public entry points called from `ml/run_nightly.py.main()`, one per
active store, after the existing forecast loop completes:

  - `run_evaluation_pass(conn, store_id, today)`: for each of the three
    targets (REVENUE / BUSY_HOURS / MENU_ITEM) fetch reconciled rows over
    the trailing 28 days, build an `EvaluationInput`, and upsert one row
    into `MlForecastEvaluation`.

  - `run_consistency_check(conn, store_id, today)`: for the next 14 days
    of forecasts, compute the `revenue / Σ(item)` discrepancy per
    store-day and log a WARNING when |discrepancyPct| >= 15%.

Each fetch helper takes the LATEST `generatedAt` per row key so the
evaluator sees the most-recent forecast for each historical day.
"""
from __future__ import annotations

import datetime as dt
import logging
from typing import Iterable

import numpy as np
import pandas as pd

from ml.evaluation.consistency import compute_revenue_item_discrepancy
from ml.evaluation.evaluator import EvaluationInput, build_evaluation_row, upsert_evaluation_row
from ml.features.closed_days import not_a_full_day_sql

_LOG = logging.getLogger(__name__)

# 35 days so the trailing 28d evaluation window always has a full t-7 lookback
# for seasonal-naive. With a 28d window the first 7 days have no t-7 reference
# in `by_date` and silently fall back to `actual` (0 error), biasing baselineWape
# toward zero. 35d = 28d evaluation + 7d seasonal-naive prefix.
_EVAL_WINDOW_DAYS = 35

#: The window actually SCORED. The extra 7 days that `_EVAL_WINDOW_DAYS`
#: fetches are the seasonal-naive prefix: they exist so the oldest scored date
#: has a t-7 reference, not so they can be scored themselves. Nothing used to
#: trim back to this, so the oldest 7 dates were scored with no t-7 reference
#: and fell back to their own actuals — a fifth of every night's sample handing
#: the baseline a free zero error, and a `sampleSize` of ~35 under a comment
#: promising 28.
_SCORE_WINDOW_DAYS = 28

#: How much wider a 95% prediction interval is than an 80% one, for a
#: normal-ish error: 1.96 / 1.2816. The two columns we store are the 80% ones,
#: so the 95% pair is synthesised from them by this factor.
_PI95_FROM_PI80 = 1.9599639845400545 / 1.2815515655446004
_CONSISTENCY_WINDOW_DAYS = 14
_DISCREPANCY_THRESHOLD_PCT = 15.0

#: Days a store was closed or cut short are not graded, in any of the four
#: fetches below (#550).
_FULL_DAY_ONLY = "NOT " + not_a_full_day_sql('f."storeId"', 'f."forecastDate"')

#: `horizonDay` for the pooled row — the one built from the latest forecast
#: per day, which is what the dashboard has always read. Named rather than
#: left as a bare literal 0, because it is a specific claim ("pooled across
#: whatever horizon happened to be freshest") and not "horizon zero" (F8).
POOLED_HORIZON = 0

#: Rows a horizon needs before its accuracy is written. One observation is
#: not a measurement; publishing it puts a number on the quality panel that
#: swings violently with a single day.
MIN_ROWS_PER_HORIZON = 5


# ---------------------------------------------------------------------------
# Fetch helpers — each returns a list of tuples in a documented column order.
# ---------------------------------------------------------------------------

# Each row tuple: (forecastDate, predicted, actual, p10, p90, modelVersion, baseline_predicted)
# For the trailing 28d evaluation window, `baseline_predicted` is the
# seasonal-naive y[t-7] reference taken from the actual series itself. We
# compute it in Python rather than via a SQL window for simplicity.


def _fetch_reconciled_revenue(conn, store_id: str, today: dt.date) -> list[tuple]:
    """Latest reconciled daily-revenue forecast per (storeId, forecastDate) in
    the trailing 28-day window. Filters `hourBucket = 0` (whole-day rows).
    """
    sql = f"""
        SELECT DISTINCT ON (f."forecastDate")
               f."forecastDate"::date,
               f."predictedRevenue"::float,
               f."actualRevenue"::float,
               COALESCE(f.p10, f."predictedRevenue")::float,
               COALESCE(f.p90, f."predictedRevenue")::float,
               f."modelVersion"
        FROM "ForecastDailyRevenue" f
        WHERE f."storeId" = %s
          AND f."hourBucket" = 0
          AND f."forecastSource" = 'native'
          AND f."actualRevenue" IS NOT NULL
          AND f."forecastDate" BETWEEN %s AND %s
          AND {_FULL_DAY_ONLY}
        ORDER BY f."forecastDate", f."generatedAt" DESC
    """
    window_end = today - dt.timedelta(days=1)
    window_start = today - dt.timedelta(days=_EVAL_WINDOW_DAYS)
    with conn.cursor() as cur:
        cur.execute(sql, (store_id, window_start, window_end))
        return list(cur.fetchall())


def _fetch_revenue_by_horizon(conn, store_id: str, today: dt.date) -> list[tuple]:
    """Every reconciled revenue forecast in the window, tagged with its horizon.

    Deliberately does NOT collapse to one row per date. `_fetch_reconciled_revenue`
    takes the freshest forecast per day, which is what the pooled row scores;
    this keeps all of them so each horizon can be scored on its own rows (F8).

    Horizon is the recorded `horizonDay` where present. Rows written before
    2026-08-21 fall back to `(forecastDate - generatedAt::date) + 1` — the
    `+ 1` because `forecast()` counts from the last *observed* day, so its
    1-step row lands on the generation date itself (F16).
    """
    sql = f"""
        SELECT f."forecastDate"::date,
               f."predictedRevenue"::float,
               f."actualRevenue"::float,
               COALESCE(f.p10, f."predictedRevenue")::float,
               COALESCE(f.p90, f."predictedRevenue")::float,
               f."modelVersion",
               COALESCE(f."horizonDay",
                        (f."forecastDate"::date - f."generatedAt"::date) + 1) AS horizon
        FROM "ForecastDailyRevenue" f
        WHERE f."storeId" = %s
          AND f."hourBucket" = 0
          AND f."forecastSource" = 'native'
          AND f."actualRevenue" IS NOT NULL
          AND f."forecastDate" BETWEEN %s AND %s
          AND {_FULL_DAY_ONLY}
        ORDER BY f."forecastDate"
    """
    window_end = today - dt.timedelta(days=1)
    window_start = today - dt.timedelta(days=_EVAL_WINDOW_DAYS)
    with conn.cursor() as cur:
        cur.execute(sql, (store_id, window_start, window_end))
        return list(cur.fetchall())


def _fetch_reconciled_hourly_orders(conn, store_id: str, today: dt.date) -> list[tuple]:
    """Latest reconciled hourly-orders forecast per (storeId, forecastDate, hourBucket)
    over the trailing 28 days.

    The seventh column is the hour bucket, and it is not decoration: these rows
    are ~24 per date, and the seasonal-naive baseline pairs each row with the
    same series a week earlier. Keyed on the date alone, all 24 of a day's
    buckets took one arbitrary bucket's actual from t-7 as their reference —
    lunch scored against closing time — which made `baselineWape` for
    BUSY_HOURS a comparison against nothing in particular.
    """
    sql = f"""
        SELECT DISTINCT ON (f."forecastDate", f."hourBucket")
               f."forecastDate"::date,
               f."predictedOrders"::float,
               f."actualOrders"::float,
               COALESCE(f.p10, f."predictedOrders")::float,
               COALESCE(f.p90, f."predictedOrders")::float,
               f."modelVersion",
               f."hourBucket"
        FROM "ForecastHourlyOrders" f
        WHERE f."storeId" = %s
          AND f."actualOrders" IS NOT NULL
          AND f."forecastDate" BETWEEN %s AND %s
          AND {_FULL_DAY_ONLY}
        ORDER BY f."forecastDate", f."hourBucket", f."generatedAt" DESC
    """
    window_end = today - dt.timedelta(days=1)
    window_start = today - dt.timedelta(days=_EVAL_WINDOW_DAYS)
    with conn.cursor() as cur:
        cur.execute(sql, (store_id, window_start, window_end))
        return list(cur.fetchall())


def _fetch_reconciled_menu_item(conn, store_id: str, today: dt.date) -> list[tuple]:
    """Latest reconciled menu-item forecast per (storeId, otterItemSkuId,
    forecastDate) over the trailing 28 days. Aggregated across all SKUs into
    one evaluation row (per the "one row per target per night" pattern).

    The seventh column is the SKU, for the same reason the hourly fetch carries
    its hour bucket: one row per SKU per date, and a baseline keyed on the date
    alone compared every SKU to whichever one happened to sort last a week ago.
    """
    sql = f"""
        SELECT DISTINCT ON (f."otterItemSkuId", f."forecastDate")
               f."forecastDate"::date,
               f."predictedQty"::float,
               f."actualQty"::float,
               COALESCE(f.p10, f."predictedQty")::float,
               COALESCE(f.p90, f."predictedQty")::float,
               f."modelVersion",
               f."otterItemSkuId"
        FROM "ForecastMenuItem" f
        WHERE f."storeId" = %s
          AND f."actualQty" IS NOT NULL
          AND f."forecastDate" BETWEEN %s AND %s
          AND {_FULL_DAY_ONLY}
        ORDER BY f."otterItemSkuId", f."forecastDate", f."generatedAt" DESC
    """
    window_end = today - dt.timedelta(days=1)
    window_start = today - dt.timedelta(days=_EVAL_WINDOW_DAYS)
    with conn.cursor() as cur:
        cur.execute(sql, (store_id, window_start, window_end))
        return list(cur.fetchall())


def _fetch_future_revenue(conn, store_id: str, today: dt.date) -> list[tuple]:
    """Latest predicted revenue per (storeId, forecastDate) for the next 14 days."""
    sql = """
        SELECT DISTINCT ON (f."forecastDate")
               f."forecastDate"::date,
               f."predictedRevenue"::float
        FROM "ForecastDailyRevenue" f
        WHERE f."storeId" = %s
          AND f."hourBucket" = 0
          AND f."forecastDate" BETWEEN %s AND %s
        ORDER BY f."forecastDate", f."generatedAt" DESC
    """
    end = today + dt.timedelta(days=_CONSISTENCY_WINDOW_DAYS)
    with conn.cursor() as cur:
        cur.execute(sql, (store_id, today, end))
        return list(cur.fetchall())


def _fetch_future_items_with_price(conn, store_id: str, today: dt.date) -> list[tuple]:
    """Predicted items joined with their avg price from recent OtterMenuItem rows.

    Returns (forecastDate, otterItemSkuId, predictedQty, avgPrice) tuples.
    Items lacking a recent price get avgPrice = 1.0 (degraded comparison —
    the consistency check then compares predicted-revenue vs Σ-predicted-qty
    as a unit-less ratio for those rows).
    """
    sql = """
        WITH recent_price AS (
            SELECT "itemName",
                   AVG(
                       CASE
                           WHEN COALESCE("fpQuantitySold",0) + COALESCE("tpQuantitySold",0) > 0
                           THEN (COALESCE("fpTotalSales",0) + COALESCE("tpTotalSales",0))
                              / NULLIF(COALESCE("fpQuantitySold",0) + COALESCE("tpQuantitySold",0), 0)
                           ELSE NULL
                       END
                   ) AS avg_price
            FROM "OtterMenuItem"
            WHERE "storeId" = %s
              AND "isModifier" = false
              AND date >= %s
            GROUP BY "itemName"
        )
        SELECT DISTINCT ON (f."otterItemSkuId", f."forecastDate")
               f."forecastDate"::date,
               f."otterItemSkuId",
               f."predictedQty"::float,
               COALESCE(rp.avg_price, 1.0)::float AS avg_price
        FROM "ForecastMenuItem" f
        LEFT JOIN recent_price rp ON rp."itemName" = f."otterItemSkuId"
        WHERE f."storeId" = %s
          AND f."forecastDate" BETWEEN %s AND %s
        ORDER BY f."otterItemSkuId", f."forecastDate", f."generatedAt" DESC
    """
    end = today + dt.timedelta(days=_CONSISTENCY_WINDOW_DAYS)
    price_lookback = today - dt.timedelta(days=60)
    with conn.cursor() as cur:
        cur.execute(sql, (store_id, price_lookback, store_id, today, end))
        return list(cur.fetchall())


# ---------------------------------------------------------------------------
# Builders: turn fetched rows into an EvaluationInput.
# ---------------------------------------------------------------------------


#: Share of scored rows that may have no earlier week to compare with before
#: the baseline stops speaking for the window, and we say so.
_BASELINE_FALLBACK_WARN = 0.10


def _seasonal_naive_baseline(
    dates: list[dt.date],
    actuals: np.ndarray,
    series: list | None = None,
    score_from: dt.date | None = None,
) -> np.ndarray:
    """Compute y[t-7] from the observed actuals, or y[t-14] when t-7 was not a
    day to compare with (closed or cut short, #550). With neither, NaN, which
    the evaluator leaves out of `baselineWape`.

    `series` names which series each row belongs to — the hour bucket for
    BUSY_HOURS, the SKU for MENU_ITEM — and the lookup is keyed on
    `(series, date)`. Daily revenue has one row per date and passes None.

    Without it the lookup was keyed on the date alone while the caller handed
    in ~24 rows (or one per SKU) per date, so the dict kept only the last row
    written for each day and handed that single actual to every row of the day
    a week later. Every hour of a Tuesday was scored against one hour of the
    Tuesday before it. The `baselineWape` that came out is the denominator of
    the model's skill ratio, which is what the operator gate reads.

    `score_from` marks where the scored window begins. Rows before it are the
    seasonal-naive prefix: they populate the lookup and are not returned, so
    the result lines up with the scored rows alone. Passing None returns one
    value per input row.

    Such a row used to take its own actual, which scores zero error: a holiday
    week made last week's sales look like a perfect prediction a week later.
    With the 7-day prefix in front of the scored window it should be rare, so
    past `_BASELINE_FALLBACK_WARN` of the window we say so at warning level.
    """
    keys = series if series is not None else [None] * len(dates)
    by_key = {(k, d): float(a) for k, d, a in zip(keys, dates, actuals)}
    out = []
    fallback_count = 0
    for k, d in zip(keys, dates):
        if score_from is not None and d < score_from:
            continue
        prev = by_key.get((k, d - dt.timedelta(days=7)))
        if prev is None:
            prev = by_key.get((k, d - dt.timedelta(days=14)))
        if prev is None:
            fallback_count += 1
            out.append(float("nan"))
        else:
            out.append(float(prev))
    if fallback_count > 0:
        share = fallback_count / len(out) if out else 0.0
        _LOG.log(
            logging.WARNING if share > _BASELINE_FALLBACK_WARN else logging.DEBUG,
            "_seasonal_naive_baseline: %d/%d scored rows (%.0f%%) have no "
            "earlier week to compare with; baselineWape leaves them out",
            fallback_count,
            len(out),
            share * 100.0,
        )
    return np.asarray(out, dtype=float)


def split_rows_by_horizon(
    rows: list[tuple],
    *,
    min_rows: int = 1,
    horizon_index: int = 6,
) -> dict[int, list[tuple]]:
    """Group reconciled rows by the horizon they were forecast at.

    A row whose horizon is missing or non-positive is dropped: a "forecast"
    generated on or after the day it predicts is not a forecast, and scoring
    it would flatter every metric it touches.

    `min_rows` defaults to no floor: grouping is grouping. The publishing
    policy (`MIN_ROWS_PER_HORIZON`) belongs to the caller that writes rows.
    """
    grouped: dict[int, list[tuple]] = {}
    for row in rows:
        horizon = row[horizon_index] if len(row) > horizon_index else None
        if horizon is None:
            continue
        horizon = int(horizon)
        if horizon <= 0:
            continue
        grouped.setdefault(horizon, []).append(row)
    return {h: rs for h, rs in sorted(grouped.items()) if len(rs) >= min_rows}


def _build_eval_input(
    rows: list[tuple],
    *,
    target: str,
    store_id: str,
    today: dt.date,
    horizon_day: int = POOLED_HORIZON,
    series_index: int | None = None,
    min_scored_rows: int = 0,
) -> EvaluationInput | None:
    if not rows:
        return None
    all_dates = [r[0] for r in rows]
    all_acts = np.asarray([r[2] for r in rows], dtype=float)
    # `series_index` names the column that separates one series from another
    # within a date — the hour bucket, the SKU. Targets with one row per date
    # leave it None.
    all_series = None if series_index is None else [r[series_index] for r in rows]

    # The baseline is built from EVERY fetched row, so the 7-day prefix can
    # serve as a t-7 reference; only the trailing `_SCORE_WINDOW_DAYS` come
    # back, and only those are scored.
    score_from = today - dt.timedelta(days=_SCORE_WINDOW_DAYS)
    baseline_preds = _seasonal_naive_baseline(
        all_dates, all_acts, all_series, score_from=score_from
    )

    rows = [r for r in rows if r[0] >= score_from]
    if not rows:
        return None
    # The caller's floor applies to the rows that are SCORED, not to the rows
    # that were fetched. `split_rows_by_horizon` counts over the full 35-day
    # fetch, and the trim above drops the 7-day prefix that only ever existed
    # to give the seasonal-naive baseline a t-7 reference. A horizon with five
    # fetched rows, three of them in that prefix, cleared a floor of five and
    # then published a statistic computed from two.
    if len(rows) < min_scored_rows:
        return None

    dates = [r[0] for r in rows]
    preds = np.asarray([r[1] for r in rows], dtype=float)
    acts = np.asarray([r[2] for r in rows], dtype=float)
    p10 = np.asarray([r[3] for r in rows], dtype=float)
    p90 = np.asarray([r[4] for r in rows], dtype=float)
    # The window pools every model generation that ran during it, but the row
    # carries one label. Take the NEWEST contributing version: `rows` is ordered
    # by forecastDate ASC, so rows[0] was the OLDEST — which stamped a trailing
    # statistic with a model that had already been retired (a July model
    # labelled coverage for windows ending 2026-08-20, right after the
    # 2026-08-19 model change). Newest is still an approximation of a pooled
    # number, but it names the generation the window is converging on rather
    # than the one it is leaving.
    # The NEWEST contributing generation. `rows[-1]` is only the newest row
    # when the fetch ordered by date — true for revenue and hourly orders,
    # false for MENU_ITEM, whose SQL orders by SKU first, so its last row was
    # the last SKU's last date rather than the window's newest. Ask the dates.
    by_date = sorted(
        (r for r in rows if r[5]), key=lambda r: r[0], reverse=True
    )
    model_version = (by_date[0][5] if by_date else None) or "unknown"

    # We only have 80% PI columns, so the 95% one is synthesised by widening
    # that half-width. For a normal-ish error the ratio of the two z-scores is
    # 1.96 / 1.2816 ≈ 1.53, not the 2.0 this used — a 30% over-wide interval,
    # which over-covers and so flatters `intervalCoverage95`. Nothing in src/
    # reads that column yet; it would have been wrong the day someone did.
    half80 = (p90 - p10) / 2.0
    centre = preds
    lower95 = centre - half80 * _PI95_FROM_PI80
    upper95 = centre + half80 * _PI95_FROM_PI80

    window_start = min(dates)
    window_end = max(dates)
    return EvaluationInput(
        target=target,
        store_id=store_id,
        model_version=model_version,
        horizon_day=horizon_day,
        window_start=window_start,
        window_end=window_end,
        actuals=acts,
        predictions=preds,
        lower80=p10,
        upper80=p90,
        lower95=lower95,
        upper95=upper95,
        baseline_predictions=baseline_preds,
        enriched_predictions=None,
        stale_row_count=0,
    )


# ---------------------------------------------------------------------------
# Public entry points.
# ---------------------------------------------------------------------------


def _write_revenue_horizon_rows(conn, store_id: str, today: dt.date) -> int:
    """One MlForecastEvaluation row per horizon with enough reconciled rows.

    Failure here must not cost the pooled row that was already written, so it
    is caught and logged rather than raised — the per-horizon rows are an
    addition to the evaluation, not a precondition for it.
    """
    try:
        rows = _fetch_revenue_by_horizon(conn, store_id, today)
    except Exception as exc:  # pragma: no cover - defensive
        _LOG.warning("evaluator: per-horizon fetch failed for %s: %s", store_id, exc)
        return 0

    written = 0
    for horizon, horizon_rows in split_rows_by_horizon(
        rows, min_rows=MIN_ROWS_PER_HORIZON
    ).items():
        inp = _build_eval_input(
            horizon_rows,
            target="REVENUE",
            store_id=store_id,
            today=today,
            horizon_day=horizon,
            min_scored_rows=MIN_ROWS_PER_HORIZON,
        )
        if inp is None:
            continue
        upsert_evaluation_row(conn, build_evaluation_row(inp))
        written += 1

    if written:
        _LOG.info("evaluator: wrote %d per-horizon REVENUE rows for %s", written, store_id)
    return written


def run_evaluation_pass(conn, store_id: str, today: dt.date) -> int:
    """Build + upsert one MlForecastEvaluation row per target for the store.

    Returns the number of rows written (0-3). A return of 0 means no target had
    reconciled rows yet — legitimate for a warming-up store, but the caller
    surfaces it so a silently-empty pass can't masquerade as a healthy run.
    """
    written = 0

    rev_rows = _fetch_reconciled_revenue(conn, store_id, today)
    rev_input = _build_eval_input(rev_rows, target="REVENUE", store_id=store_id, today=today)
    if rev_input is not None:
        upsert_evaluation_row(conn, build_evaluation_row(rev_input))
        written += 1
        _LOG.info("evaluator: wrote REVENUE row for %s (n=%d)", store_id, rev_input.actuals.size)

    hr_rows = _fetch_reconciled_hourly_orders(conn, store_id, today)
    hr_input = _build_eval_input(
        hr_rows, target="BUSY_HOURS", store_id=store_id, today=today, series_index=6
    )
    if hr_input is not None:
        upsert_evaluation_row(conn, build_evaluation_row(hr_input))
        written += 1
        _LOG.info("evaluator: wrote BUSY_HOURS row for %s (n=%d)", store_id, hr_input.actuals.size)

    item_rows = _fetch_reconciled_menu_item(conn, store_id, today)
    item_input = _build_eval_input(
        item_rows, target="MENU_ITEM", store_id=store_id, today=today, series_index=6
    )
    if item_input is not None:
        upsert_evaluation_row(conn, build_evaluation_row(item_input))
        written += 1
        _LOG.info("evaluator: wrote MENU_ITEM row for %s (n=%d)", store_id, item_input.actuals.size)

    # Per-horizon REVENUE rows, after the three pooled ones (F8). Last so the
    # pooled rows are already committed if this fetch finds nothing — and so the
    # established fetch order the callers' fixtures depend on is undisturbed.
    written += _write_revenue_horizon_rows(conn, store_id, today)

    return written


def run_consistency_check(conn, store_id: str, today: dt.date) -> None:
    """Compare predicted daily revenue vs Σ(item-qty × avgPrice) for the next 14
    days. Log a WARNING per store-day with |discrepancyPct| >= 15.
    """
    rev_rows = _fetch_future_revenue(conn, store_id, today)
    item_rows = _fetch_future_items_with_price(conn, store_id, today)
    if not rev_rows:
        _LOG.info("consistency: no future revenue rows for %s — skipping", store_id)
        return

    rev_df = pd.DataFrame(rev_rows, columns=["forecastDate", "predictedRevenue"])
    rev_df["storeId"] = store_id

    if item_rows:
        items_df = pd.DataFrame(
            item_rows, columns=["forecastDate", "otterItemSkuId", "predictedQty", "avgPrice"]
        )
        items_df["storeId"] = store_id
    else:
        items_df = pd.DataFrame(
            columns=["storeId", "forecastDate", "otterItemSkuId", "predictedQty", "avgPrice"]
        )

    merged = compute_revenue_item_discrepancy(rev_df, items_df)
    flagged = merged[
        merged["discrepancyPct"].abs() >= _DISCREPANCY_THRESHOLD_PCT
    ]
    for _, row in flagged.iterrows():
        _LOG.warning(
            # The gap only: job logs are read outside the company.
            "consistency: store=%s date=%s discrepancy=%.1f%%",
            store_id,
            row["forecastDate"],
            float(row["discrepancyPct"]),
        )
