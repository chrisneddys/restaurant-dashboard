"""Nightly entry point — orchestrates training + forecasting for every
active store and persists the results to Postgres.

Architectural rules (Phase 5 plan):
  - Do not train models inside Vercel functions.
  - Do not retrain per request.
  - Forecasts are computed in batch off-platform; the dashboard reads
    precomputed predictions from Postgres.

Workflow:
  1. Open an MlTrainingRun per (target, store) with status RUNNING.
  2. Fit the recent pattern (`ml.models.recent_pattern`). For revenue, score
     XGBoost against it on past weeks and serve whichever has been closer.
  3. Insert the forecast rows: sales per day and orders per hour for the next
     14 days, the top items for the next 7.
  4. Close the run with mape/mae/sampleSize and SUCCEEDED status.
  5. On exception, close the run with FAILED + errorMessage and continue.
"""
from __future__ import annotations

import dataclasses
import datetime as dt
import functools
import json
import os
import sys
import time
import traceback
from zoneinfo import ZoneInfo

import pandas as pd

from ml.anomaly.interval import (
    interval_coverage_rate,
    load_reconciled_observations,
    score_interval_anomalies,
    to_anomaly_events,
)
from ml.anomaly.zscore import (
    detect_menu_item_anomalies,
    detect_revenue_anomalies,
    write_anomalies,
)
from ml.elasticity.menu_item import run_for_store as run_elasticity_for_store
from ml.db import connect, cuid_like
from ml.evaluation.nightly_integration import (
    run_consistency_check,
    run_evaluation_pass,
)
from ml.evaluation.promotion import (
    PromotionDecision,
    decide_promotion,
    select_with_gate,
    should_promote_enriched,
    transfer_forecast_wape,
)
from ml.evaluation.reconcile import reconcile_past_forecasts
from ml.evaluation.horizon_calibration import load_horizon_widths
from ml.features.closed_days import load_closed_days, load_early_closes
from ml.features.hourly_orders import load_hourly_orders
from ml.features.menu_item import load_item_quantities, load_top_items
from ml.features.revenue import (
    list_active_store_ids,
    list_stores_by_stage,
    load_account_store_ids,
    load_daily_revenue,
)
from ml.lifecycle import (
    READY_PROMOTION_MIN_SAMPLE,
    READY_PROMOTION_MIN_SCORED_DAYS,
    flip_to_ready,
    should_promote_to_ready,
)
from ml.transfer.hollywood_prior import write_transfer_forecasts_for_store
from ml.growth.generators import REGISTRY as GROWTH_REGISTRY
from ml.growth.writer import write_opportunities
from ml.models import recent_pattern
from ml.models.recent_pattern import StorePattern
from ml.models.revenue import forecast as forecast_revenue
from ml.models.revenue import train as train_revenue


REVENUE_HORIZON_DAYS = 14
MENU_ITEM_HORIZON_DAYS = 7
BUSY_HOURS_HORIZON_DAYS = 14
TOP_N_ITEMS_PER_STORE = 30
MODEL_TYPE = "xgboost"
PATTERN_MODEL_TYPE = "recent-pattern"
#: The stores' own clock: "today" is the day they are about to open.
STORE_TIMEZONE = ZoneInfo("America/Los_Angeles")

#: The XGBoost revenue model is scored against the recent pattern on this many
#: past weeks, and only at a store with enough history to train it on each.
CHALLENGER_CUTOFFS = 8
CHALLENGER_MIN_DAYS = 240
#: It is served only when its average miss is at least this much smaller, so
#: the forecast does not swap methods over a rounding difference.
CHALLENGER_MARGIN = 0.05
ENRICHED_FLAVOR = "weather-events"

#: Interval method for REVENUE (F14). "cqr" fits the conditional 10th/90th
#: quantiles and conformalises those, so the band varies by day and may be
#: asymmetric; "conformal" is the symmetric single-width predecessor.
#:
#: Backtested on Hollywood, 40 folds x 14-day horizon (n=560 per model). The
#: point forecast is untouched by this choice — WAPE was 9.48% either way —
#: so the comparison is purely about the band:
#:
#:     mean |coverage - 80%|    symmetric 9.3pp    cqr 6.2pp
#:     mean coverage            symmetric 89.3%    cqr 84.8%
#:     mean band width          symmetric 45.5%    cqr 46.9%
#:
#: A third closer to the coverage it promises, for 1.4pp more width. The
#: residual 6.2pp and the 45%+ widths are HORIZON_WIDENING_PER_DAY (F10),
#: which this does not address and which is waiting on measured widths.
#: Revert by setting this to "conformal" — no other change needed.
REVENUE_INTERVAL_METHOD = "cqr"


def _model_version() -> str:
    sha = os.environ.get("GITHUB_SHA", "local")[:8]
    stamp = dt.datetime.now(dt.timezone.utc).strftime("%Y%m%d-%H%M")
    return f"{MODEL_TYPE}-{sha}-{stamp}"


def _pattern_version(model_version: str) -> str:
    return model_version.replace(MODEL_TYPE, PATTERN_MODEL_TYPE, 1)


def _store_today() -> dt.date:
    return dt.datetime.now(STORE_TIMEZONE).date()


@functools.lru_cache(maxsize=None)
def _history(store_id: str) -> pd.DataFrame:
    """One store's daily sales. Read once a night: every store leans on them."""
    return load_daily_revenue(store_id)


@functools.lru_cache(maxsize=None)
def _early_closes(store_id: str) -> dict:
    return load_early_closes(store_id)


@functools.lru_cache(maxsize=None)
def _shared_shape(store_ids: tuple[str, ...]) -> tuple:
    """What an account's stores share: a week to lean on, and past holidays."""
    histories = {s: _history(s) for s in store_ids}
    prior = recent_pattern.longest_history_shape(histories)
    early = {s: _early_closes(s) for s in store_ids}
    return prior, recent_pattern.holiday_effects(histories, prior, early)


@functools.lru_cache(maxsize=None)
def _store_pattern(store_id: str) -> StorePattern | None:
    """The fit behind all three of a store's forecasts, or None in its first days."""
    prior, effects = _shared_shape(load_account_store_ids(store_id))
    return recent_pattern.fit_store(
        _history(store_id),
        prior=prior,
        effects=effects,
        closed=load_closed_days(store_id, _store_today()),
        early=_early_closes(store_id),
        hourly=lambda: load_hourly_orders(store_id),
    )


def _pattern_note(accuracy: recent_pattern.Accuracy) -> str:
    """How the forecast did on the last four weeks, against last week's figure."""
    naive = accuracy.naive_wape
    against = f"{naive:.4f}" if naive is not None else "unknown"
    return _promotion_note(
        PATTERN_MODEL_TYPE, f"WAPE {accuracy.wape:.4f} vs seasonal-naive {against}"
    )


def _open_run(
    target: str, scope: str, model_version: str, model_type: str = PATTERN_MODEL_TYPE
) -> str:
    run_id = cuid_like()
    sql = """
        INSERT INTO "MlTrainingRun" (id, "modelType", target, scope, "modelVersion", status)
        VALUES (%s, %s, %s, %s, %s, 'RUNNING')
    """
    with connect() as conn:
        with conn.cursor() as cur:
            cur.execute(sql, (run_id, model_type, target, scope, model_version))
    return run_id


def _never_trained(store_id: str, target: str) -> bool:
    """True when `target` has never once trained successfully at this store.

    What makes "not enough history" a new store waiting rather than a broken
    one. A store that has trained before and now reads short (its sales rows
    deleted or re-keyed, its menu re-imported under new names) is losing data,
    and that has to keep failing the night.
    """
    sql = """
        SELECT 1 FROM "MlTrainingRun"
        WHERE scope = %s AND target::text = %s AND status = 'SUCCEEDED'
        LIMIT 1
    """
    with connect() as conn:
        with conn.cursor() as cur:
            cur.execute(sql, (store_id, target))
            return cur.fetchone() is None


def _close_run(run_id: str, *, mape: float | None, mae: float | None,
               sample_size: int | None, status: str, error: str | None = None) -> None:
    sql = """
        UPDATE "MlTrainingRun"
        SET "completedAt" = CURRENT_TIMESTAMP,
            mape = %s,
            mae = %s,
            "sampleSize" = %s,
            status = %s::"MlTrainingStatus",
            "errorMessage" = %s
        WHERE id = %s
    """
    with connect() as conn:
        with conn.cursor() as cur:
            cur.execute(sql, (mape, mae, sample_size, status, error, run_id))


def _set_run_model(run_id: str, model_version: str, model_type: str) -> None:
    sql = 'UPDATE "MlTrainingRun" SET "modelVersion" = %s, "modelType" = %s WHERE id = %s'
    with connect() as conn:
        with conn.cursor() as cur:
            cur.execute(sql, (model_version, model_type, run_id))


def _select_result(baseline, enriched, *, store_id: str):
    """Thin wrapper around `select_with_gate`. Returns (chosen, label, reason)."""
    history = _history(store_id)[["date", "revenue"]]
    return select_with_gate(baseline, enriched, target="REVENUE", model_history=history)


def _challenger_wins(store_id: str) -> tuple[bool, str]:
    """Whether XGBoost would have been closer than the recent pattern lately."""
    history = _history(store_id)
    if len(history) < CHALLENGER_MIN_DAYS:
        return False, "xgboost not tried: history too short"
    prior, _ = _shared_shape(load_account_store_ids(store_id))
    last = pd.Timestamp(history["date"].max())

    def predict(known: pd.DataFrame):
        result = train_revenue(store_id, history=known)
        if result is None:
            return None
        rows = forecast_revenue(
            store_id, result, horizon_days=REVENUE_HORIZON_DAYS, history=known
        )
        return {r.forecast_date: r.predicted_revenue for r in rows}

    wapes = recent_pattern.challenger_wapes(
        history,
        prior=prior,
        predict=predict,
        cutoffs=[last - pd.Timedelta(days=7 * (i + 1)) for i in range(CHALLENGER_CUTOFFS)],
        horizon_days=REVENUE_HORIZON_DAYS,
    )
    if wapes is None:
        return False, "xgboost could not be scored"
    ours, theirs = wapes
    return (
        theirs <= ours * (1 - CHALLENGER_MARGIN),
        f"last {CHALLENGER_CUTOFFS} weeks: recent-pattern {ours:.4f}, xgboost {theirs:.4f}",
    )


def _version_with_flavor(model_version: str, result) -> str:
    flavor = getattr(result, "flavor", "baseline") or "baseline"
    return f"{model_version}-{flavor}"


def _write_revenue_forecasts(store_id: str, model_version: str, rows: list) -> int:
    if not rows:
        return 0
    sql = """
        INSERT INTO "ForecastDailyRevenue"
            (id, "storeId", "forecastDate", "hourBucket", "horizonDay",
             "predictedRevenue", p10, p90, "modelVersion", "attribution")
        VALUES (%s, %s, %s, 0, %s, %s, %s, %s, %s, %s::jsonb)
    """
    written = 0
    with connect() as conn:
        with conn.cursor() as cur:
            for r in rows:
                cur.execute(
                    sql,
                    (
                        cuid_like(),
                        store_id,
                        r.forecast_date,
                        r.horizon,
                        r.predicted_revenue,
                        r.p10,
                        r.p90,
                        model_version,
                        json.dumps(r.attribution) if r.attribution else None,
                    ),
                )
                written += 1
    return written


def _promotion_note(gate: str, gate_reason: str) -> str:
    """The promotion decision, tagged so Gate 2 can find it.

    Gate 2 greps MlTrainingRun.errorMessage for 'seasonal-naive' or 'vs
    naive', and only some of `select_with_gate`'s reasons contain either:
    'enriched_skipped: enriched model returned None (...)' and 'fallback
    (WAPE undefined for holdout); ...' contain neither. Recording the raw
    reason therefore left a healthy run looking like one that never
    evaluated the gate — and the enriched variant is skipped whenever
    external-signal coverage drops below 0.6, so a degraded weather feed
    alone was enough to trip it. That is the same false alarm this module
    set out to end, one layer down.

    The prefix is the invariant: whatever `decide_promotion` says, the run
    records that a seasonal-naive promotion decision was reached.
    """
    return f"seasonal-naive promotion decision \u2014 {gate}: {gate_reason}"


def run_revenue_for_store(store_id: str, model_version: str) -> dict:
    """Forecast one store's sales per day for the next two weeks."""
    pattern_version = _pattern_version(model_version)
    run_id = _open_run("REVENUE", store_id, pattern_version)
    try:
        store = _store_pattern(store_id)
        if store is None:
            _close_run(
                run_id, mape=None, mae=None, sample_size=None,
                status="FAILED", error="insufficient_history",
            )
            return {"store_id": store_id, "ok": False, "reason": "insufficient_history"}

        try:
            challenger, contest = _challenger_wins(store_id)
        except Exception as exc:  # pylint: disable=broad-except
            # The contest is a bonus. Losing it must not cost the store its forecast.
            challenger, contest = False, f"xgboost failed: {type(exc).__name__}: {exc}"
        if challenger:
            try:
                return _serve_xgboost_revenue(store_id, run_id, model_version, store, contest)
            except Exception as exc:  # pylint: disable=broad-except
                contest = f"{contest}; serving xgboost failed: {type(exc).__name__}: {exc}"
                _set_run_model(run_id, pattern_version, PATTERN_MODEL_TYPE)

        written = _write_revenue_forecasts(
            store_id, pattern_version, store.revenue_rows(_store_today(), REVENUE_HORIZON_DAYS)
        )
        _close_run(
            run_id,
            mape=store.accuracy.wape,
            mae=store.accuracy.mae,
            sample_size=store.open_days,
            status="SUCCEEDED",
            error=f"{_pattern_note(store.accuracy)}; {contest}",
        )
        return {
            "store_id": store_id,
            "ok": True,
            "rows_written": written,
            "mape": store.accuracy.wape,
            "mae": store.accuracy.mae,
            "sample_size": store.open_days,
            "model_flavor": PATTERN_MODEL_TYPE,
            "selection": contest,
        }
    except Exception as exc:  # pylint: disable=broad-except
        tb = traceback.format_exc()
        _close_run(
            run_id, mape=None, mae=None, sample_size=None, status="FAILED",
            error=f"{type(exc).__name__}: {exc}\n{tb[-500:]}",
        )
        return {"store_id": store_id, "ok": False, "reason": str(exc)}


def _serve_xgboost_revenue(
    store_id: str, run_id: str, model_version: str, store: StorePattern, contest: str
) -> dict:
    """The XGBoost revenue forecast, at a store where it has been closer."""
    history = _history(store_id)
    baseline = train_revenue(
        store_id, enriched=False, history=history, interval_method=REVENUE_INTERVAL_METHOD
    )
    enriched = train_revenue(
        store_id, enriched=True, history=history, interval_method=REVENUE_INTERVAL_METHOD
    )
    result, gate, gate_reason = _select_result(baseline, enriched, store_id=store_id)
    version = _version_with_flavor(model_version, result)
    _set_run_model(run_id, version, MODEL_TYPE)
    rows = forecast_revenue(
        store_id,
        result,
        horizon_days=REVENUE_HORIZON_DAYS,
        # Measured per-horizon interval widths. Empty until a store has enough
        # reconciled rows, in which case forecast() keeps its own.
        horizon_widths=load_horizon_widths(store_id),
        history=history,
    )
    written = _write_revenue_forecasts(store_id, version, _to_open_hours(rows, store))
    # The decision is recorded whatever it was: Gate 2 of the operator check
    # reads a run that says nothing as a gate that never ran.
    _close_run(
        run_id,
        mape=result.mape,
        mae=result.mae,
        sample_size=result.sample_size,
        status="SUCCEEDED",
        error=f"{_promotion_note(gate, gate_reason)}; {contest}",
    )
    return {
        "store_id": store_id,
        "ok": True,
        "rows_written": written,
        "mape": result.mape,
        "mae": result.mae,
        "sample_size": result.sample_size,
        "model_flavor": result.flavor,
        "selection": gate,
    }


def _to_open_hours(rows: list, store: StorePattern) -> list:
    """The same rows, with only the hours the store is open on a day it closes or is cut short."""
    out = []
    for r in rows:
        share = store.open_share(r.forecast_date)
        out.append(r if share == 1.0 else dataclasses.replace(
            r,
            predicted_revenue=r.predicted_revenue * share,
            p10=r.p10 * share,
            p90=r.p90 * share,
            attribution=None,
        ))
    return out


def _write_menu_item_forecasts(
    store_id: str, item_name: str, model_version: str, rows: list
) -> int:
    if not rows:
        return 0
    sql = """
        INSERT INTO "ForecastMenuItem"
            (id, "storeId", "otterItemSkuId", "forecastDate",
             "predictedQty", p10, p90, "modelVersion")
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
    """
    written = 0
    with connect() as conn:
        with conn.cursor() as cur:
            for r in rows:
                cur.execute(
                    sql,
                    (
                        cuid_like(),
                        store_id,
                        item_name,
                        r.forecast_date,
                        r.predicted_qty,
                        r.p10,
                        r.p90,
                        model_version,
                    ),
                )
                written += 1
    return written


def run_menu_items_for_store(store_id: str, model_version: str) -> dict:
    """Forecast the store's top items per day for the next week."""
    model_version = _pattern_version(model_version)
    run_id = _open_run("MENU_ITEM", store_id, model_version)

    def fail(reason: str, error: str, **extra) -> dict:
        _close_run(
            run_id, mape=None, mae=None, sample_size=None, status="FAILED", error=error
        )
        return {"store_id": store_id, "ok": False, "reason": reason, **extra}

    try:
        store = _store_pattern(store_id)
        items = load_top_items(
            store_id, top_n=TOP_N_ITEMS_PER_STORE, lookback_days=recent_pattern.SCORE_DAYS
        )
        if not items:
            return fail("no_items_in_lookback", "no_items_in_lookback")
        if store is None:
            # A store that opened recently. The error text is what
            # operator_gate_check's Gate 1 reads as "not enough history yet".
            return fail("insufficient_history", "insufficient_history")
        sold = load_item_quantities(store_id)
        forecasts = recent_pattern.forecast_items(
            store,
            sold,
            names=items,
            today=_store_today(),
            horizon_days=MENU_ITEM_HORIZON_DAYS,
        )
    except Exception as exc:  # pylint: disable=broad-except
        return fail(str(exc), f"{type(exc).__name__}: {exc}")

    written = 0
    scored: list[tuple[float, recent_pattern.Accuracy]] = []
    failed_items: list[str] = []
    for item_name, (accuracy, rows) in forecasts.items():
        try:
            written += _write_menu_item_forecasts(store_id, item_name, model_version, rows)
            if accuracy is not None:
                volume = float(sold[item_name].tail(recent_pattern.SCORE_DAYS).sum())
                scored.append((volume, accuracy))
        except Exception as exc:  # pylint: disable=broad-except
            failed_items.append(item_name)
            print(f"menu_item {store_id}/{item_name} failed: {exc}")

    if not forecasts:
        # `operator_gate_check` reads this as waiting, not broken.
        return fail("insufficient_history", "insufficient_history", failed_count=len(items))
    if len(failed_items) == len(forecasts):
        return fail(
            "all_items_failed", f"all_items_failed ({len(failed_items)})",
            failed_count=len(failed_items),
        )

    # Weighted by how much each item sells, so a side that sells twice a day
    # does not speak as loudly as the burger. None while every item is under
    # two weeks old: they are forecast, but there is nothing to score yet.
    total = sum(v for v, _ in scored)
    wape = sum(v * a.wape for v, a in scored) / total if scored else None
    _close_run(
        run_id,
        mape=wape,
        mae=sum(a.mae for _, a in scored) / len(scored) if scored else None,
        sample_size=store.open_days,
        status="SUCCEEDED",
        error=f"{len(failed_items)} items failed" if failed_items else None,
    )
    return {
        "store_id": store_id,
        "ok": True,
        "items_forecast": len(forecasts) - len(failed_items),
        "items_unscored": len(forecasts) - len(failed_items) - len(scored),
        "items_failed": len(failed_items),
        "rows_written": written,
        "avg_mape": wape,
    }


def _write_hourly_order_forecasts(store_id: str, model_version: str, rows: list) -> int:
    if not rows:
        return 0
    sql = """
        INSERT INTO "ForecastHourlyOrders"
            (id, "storeId", "forecastDate", "hourBucket",
             "predictedOrders", p10, p90, "modelVersion")
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
    """
    written = 0
    with connect() as conn:
        with conn.cursor() as cur:
            for r in rows:
                cur.execute(
                    sql,
                    (
                        cuid_like(),
                        store_id,
                        r.forecast_date,
                        r.hour_bucket,
                        r.predicted_orders,
                        r.p10,
                        r.p90,
                        model_version,
                    ),
                )
                written += 1
    return written


def run_busy_hours_for_store(store_id: str, model_version: str) -> dict:
    """Forecast orders per hour for the next two weeks."""
    start = time.perf_counter()
    model_version = _pattern_version(model_version)
    run_id = _open_run("BUSY_HOURS", store_id, model_version)

    def fail(reason: str, error: str) -> dict:
        _close_run(
            run_id, mape=None, mae=None, sample_size=None, status="FAILED", error=error
        )
        return {
            "store_id": store_id,
            "ok": False,
            "reason": reason,
            "duration_ms": round((time.perf_counter() - start) * 1000),
        }

    try:
        store = _store_pattern(store_id)
        accuracy, rows = (None, []) if store is None else recent_pattern.forecast_hours(
            store,
            load_hourly_orders(store_id),
            today=_store_today(),
            horizon_days=BUSY_HOURS_HORIZON_DAYS,
        )
        if accuracy is None:
            return fail("insufficient_hourly_history", "insufficient_hourly_history")
        written = _write_hourly_order_forecasts(store_id, model_version, rows)
        _close_run(
            run_id,
            mape=accuracy.wape,
            mae=accuracy.mae,
            sample_size=store.open_days,
            status="SUCCEEDED",
            error=_pattern_note(accuracy),
        )
        return {
            "store_id": store_id,
            "ok": True,
            "rows_written": written,
            "mape": accuracy.wape,
            "mae": accuracy.mae,
            "sample_size": store.open_days,
            "duration_ms": round((time.perf_counter() - start) * 1000),
        }
    except Exception as exc:  # pylint: disable=broad-except
        tb = traceback.format_exc()
        return fail(str(exc), f"{type(exc).__name__}: {exc}\n{tb[-500:]}")


def run_anomaly_detection_for_store(store_id: str) -> dict:
    """Score revenue against its own prediction intervals, and top-N item
    quantities against the trailing 28-day distribution.

    Revenue uses `ml.anomaly.interval` when the store has reconciled
    forecasts, falling back to the z-score detector when it does not.
    Menu items remain on z-score — they have no per-SKU interval to score
    against yet.

    Anomaly detection has no MlTrainingRun row — it's a thresholding
    pass over the data, not a training job. Failures bubble up and
    stop the per-store loop iteration.
    """
    try:
        # Prefer the interval detector: it scores every reconciled day in the
        # window against that day's own P10/P90, so weekly seasonality is
        # already accounted for and a skipped nightly backfills itself (F4).
        # The z-score path stays as the fallback for a store that has no
        # reconciled forecasts yet — a warming-up store, or a first run.
        #
        # The fallback keys on whether reconciled rows EXIST, not on whether
        # the interval detector found anything. It used to fall back whenever
        # the interval detector returned an empty list — which is what a
        # normal, quiet week returns — so a store with good forecasts got the
        # blunt z-score detector on exactly the nights the better one had
        # judged nothing unusual, and the z-score then raised the alerts the
        # interval had correctly declined to.
        observations = load_reconciled_observations(store_id)
        # Breach rate is calibration health, not an alert. Reported so a
        # drifting band shows up in the nightly log rather than only as a
        # change in how often the inbox fills (F10).
        coverage = interval_coverage_rate(observations)
        if observations:
            revenue_anomalies = to_anomaly_events(score_interval_anomalies(observations))
            detector = "interval"
        else:
            revenue_anomalies = detect_revenue_anomalies(store_id)
            detector = "zscore"
        item_anomalies = detect_menu_item_anomalies(
            store_id, load_top_items(store_id, top_n=TOP_N_ITEMS_PER_STORE)
        )
        all_anomalies = revenue_anomalies + item_anomalies
        written = write_anomalies(store_id, all_anomalies)
        return {
            "store_id": store_id,
            "ok": True,
            "revenue_detector": detector,
            "interval_coverage80": round(coverage, 3) if coverage is not None else None,
            "revenue_count": len(revenue_anomalies),
            "menu_item_count": len(item_anomalies),
            "rows_written": written,
        }
    except Exception as exc:  # pylint: disable=broad-except
        return {"store_id": store_id, "ok": False, "reason": str(exc)}


def resolve_hollywood_store_id() -> str | None:
    """Resolve the operational anchor store by name suffix.

    Per project memory `project_store_lifecycle`, Hollywood is the only
    operational store today. The production row's name is
    "Chris N Eddys - Hollywood"; we match on suffix so this works in any
    environment without a hard-coded ID.
    """
    with connect() as conn, conn.cursor() as cur:
        cur.execute(
            'SELECT id FROM "Store" '
            'WHERE name ILIKE %s AND "isActive" = true '
            'AND "lifecycleStage" = \'ready\'::"LifecycleStage" LIMIT 1',
            ("%Hollywood",),
        )
        row = cur.fetchone()
    return row[0] if row else None


def _load_store_init_scalar(store_id: str) -> float | None:
    with connect() as conn, conn.cursor() as cur:
        cur.execute(
            'SELECT "initialTransferScalar" FROM "Store" WHERE id = %s',
            (store_id,),
        )
        row = cur.fetchone()
    return float(row[0]) if row and row[0] is not None else None


def run_transfer_forecasts_for_store(
    store_id: str, hollywood_store_id: str, model_version: str,
) -> dict:
    initial = _load_store_init_scalar(store_id)
    transfer_version = f"transfer-{model_version}"
    with connect() as conn:
        result = write_transfer_forecasts_for_store(
            conn,
            new_store_id=store_id,
            hollywood_store_id=hollywood_store_id,
            model_version=transfer_version,
            initial_scalar=initial,
        )
    return {
        "store_id": store_id,
        "ok": result.ok,
        "rows_written": result.revenue_rows_written,
        "scalar_used": result.scalar_used,
        "warning": result.warning or None,
    }


def maybe_promote_to_ready(store_id: str, native_result: dict) -> dict:
    """Run the warming_up -> ready check after a successful native train.

    Native WAPE comes from the store's most recent pooled MlForecastEvaluation
    row (REVENUE target, `horizonDay` 0), once it covers at least
    READY_PROMOTION_MIN_SCORED_DAYS days. Transfer WAPE comes from
    `transfer_forecast_wape`. The two thresholds (>=5% rel improvement,
    sample_size >= 60) are enforced by `should_promote_to_ready`.
    """
    sample_size = native_result.get("sample_size") or 0
    if sample_size < READY_PROMOTION_MIN_SAMPLE:
        return {"store_id": store_id, "promoted": False, "reason": "insufficient_sample"}

    with connect() as conn:
        with conn.cursor() as cur:
            cur.execute(
                '''
                SELECT wape, "sampleSize" FROM "MlForecastEvaluation"
                WHERE "storeId" = %s AND target = 'REVENUE'::"MlTarget"
                  AND "horizonDay" = 0
                ORDER BY "computedAt" DESC
                LIMIT 1
                ''',
                (store_id,),
            )
            row = cur.fetchone()
        if not row or row[0] is None:
            return {"store_id": store_id, "promoted": False, "reason": "no_native_wape_row"}
        if row[1] < READY_PROMOTION_MIN_SCORED_DAYS:
            return {"store_id": store_id, "promoted": False, "reason": f"scored_days={row[1]}"}
        native_wape = float(row[0])
        transfer_wape = transfer_forecast_wape(conn, store_id=store_id, lookback_days=60)
        if not should_promote_to_ready(
            native_wape=native_wape,
            transfer_wape=transfer_wape,
            sample_size=sample_size,
        ):
            return {
                "store_id": store_id,
                "promoted": False,
                "reason": (
                    f"native_wape={native_wape:.4f} "
                    f"transfer_wape={transfer_wape and round(transfer_wape, 4)} "
                    f"n={sample_size}"
                ),
            }
        flip_to_ready(conn, store_id=store_id)
    return {"store_id": store_id, "promoted": True, "native_wape": native_wape}


def run_growth_opportunities_for_store(store_id: str) -> dict:
    """Run all registered growth generators for one ready store and upsert
    the resulting GrowthOpportunity rows.

    Fail-soft per generator: a single generator throwing only loses its
    type's opportunities for the night; other generators still write.
    """
    today = dt.date.today()
    total_written = 0
    generator_results: list[dict] = []
    with connect() as conn:
        for opp_type, gen_fn in GROWTH_REGISTRY:
            try:
                ops = gen_fn(conn, store_id=store_id, as_of_date=today)
                written = write_opportunities(conn, ops)
                total_written += written
                generator_results.append({"type": opp_type, "ok": True, "count": len(ops), "written": written})
            except Exception as exc:  # pylint: disable=broad-except
                generator_results.append({"type": opp_type, "ok": False, "reason": f"{type(exc).__name__}: {exc}"})
    return {"store_id": store_id, "total_written": total_written, "generators": generator_results}


def _score_past_forecasts(store_id: str) -> int:
    """Fill in what past days really did, then score the forecasts against it.

    Runs for `ready` and `warming_up` stores alike: the warming_up -> ready
    check reads these scores, so without them a store could never be promoted.
    Returns the count of failures.
    """
    failures = 0
    try:
        reconcile_result = reconcile_past_forecasts(store_id)
        print({"phase": "RECONCILE", **reconcile_result})
    except Exception as exc:  # pylint: disable=broad-except
        print({"phase": "RECONCILE", "store_id": store_id, "ok": False, "reason": str(exc)})
        failures += 1

    try:
        with connect() as conn:
            eval_rows = run_evaluation_pass(conn, store_id, dt.date.today())
            run_consistency_check(conn, store_id, dt.date.today())
        # Report the row count so a pass that silently wrote nothing is visible
        # rather than showing a bare ok:True. Zero is legitimate for warming-up
        # stores (no reconciled history yet), so we warn instead of failing.
        print({"phase": "EVALUATE", "store_id": store_id, "ok": True, "rows": eval_rows})
        if eval_rows == 0:
            print({
                "phase": "EVALUATE",
                "store_id": store_id,
                "warning": "no MlForecastEvaluation rows written",
            })
    except Exception as exc:  # pylint: disable=broad-except
        print({"phase": "EVALUATE", "store_id": store_id, "ok": False, "reason": str(exc)})
        failures += 1
    return failures


def _run_full_pipeline_for_store(store_id: str, model_version: str) -> int:
    """Run the post-W1-4 pipeline for one `ready` store.

    Returns the count of failures. Extracted so the main() loop can run the
    same sequence whether the store is in `ready` or has just been promoted
    from `warming_up` mid-loop.
    """
    failures = 0
    menu_result = run_menu_items_for_store(store_id, model_version)
    print({"target": "MENU_ITEM", **menu_result})
    if (menu_result.get("reason") == "insufficient_history"
            and _never_trained(store_id, "MENU_ITEM")):
        print({"phase": "LIFECYCLE", "store_id": store_id, "target": "MENU_ITEM",
               "action": "waiting_for_history"})
    elif not menu_result.get("ok"):
        failures += 1

    busy_hours_result = run_busy_hours_for_store(store_id, model_version)
    print({"target": "BUSY_HOURS", **busy_hours_result})
    if (busy_hours_result.get("reason") == "insufficient_hourly_history"
            and _never_trained(store_id, "BUSY_HOURS")):
        print({"phase": "LIFECYCLE", "store_id": store_id, "target": "BUSY_HOURS",
               "action": "waiting_for_history"})
    elif not busy_hours_result.get("ok"):
        failures += 1

    anomaly_result = run_anomaly_detection_for_store(store_id)
    print({"phase": "ANOMALY", **anomaly_result})
    if not anomaly_result.get("ok"):
        failures += 1

    elasticity_result = run_elasticity_for_store(store_id)
    print({"phase": "ELASTICITY", **elasticity_result})
    if not elasticity_result.get("ok"):
        failures += 1

    failures += _score_past_forecasts(store_id)

    # W9-10: growth opportunity generators. Fail-soft per generator.
    growth = run_growth_opportunities_for_store(store_id)
    print({"phase": "GROWTH", **growth})

    return failures


def main() -> int:
    model_version = _model_version()

    pre_open = list_stores_by_stage(stages=("pre_open",))
    warming_up = list_stores_by_stage(stages=("warming_up",))
    ready = list_stores_by_stage(stages=("ready",))

    for store_id in pre_open:
        print({"phase": "LIFECYCLE", "store_id": store_id, "stage": "pre_open", "action": "skipped"})

    hollywood_id = None
    if warming_up:
        hollywood_id = resolve_hollywood_store_id()
        if hollywood_id is None:
            print({"phase": "LIFECYCLE", "warning": "no_hollywood_anchor_skipping_transfers"})

    failures = 0
    for store_id in warming_up:
        if hollywood_id:
            t_result = run_transfer_forecasts_for_store(store_id, hollywood_id, model_version)
            print({"phase": "TRANSFER", **t_result})
            if not t_result.get("ok"):
                failures += 1
        # Also train native so the lifecycle gate has data to evaluate.
        revenue_result = run_revenue_for_store(store_id, model_version)
        print({"target": "REVENUE", **revenue_result})
        failures += _score_past_forecasts(store_id)
        if revenue_result.get("ok"):
            promo = maybe_promote_to_ready(store_id, revenue_result)
            print({"phase": "LIFECYCLE", **promo})
        elif revenue_result.get("reason") == "insufficient_history":
            # A warming-up store that cannot yet train natively is the state
            # `warming_up` exists to describe, not a failed night: the transfer
            # forecast above is what serves it until the gate promotes it.
            # Counting it as a failure turned every nightly red from the day
            # Van Nuys was promoted (2026-10-25) until it had 60 days of sales.
            print({"phase": "LIFECYCLE", "store_id": store_id, "stage": "warming_up",
                   "action": "waiting_for_history"})
        else:
            failures += 1

    for store_id in ready:
        revenue_result = run_revenue_for_store(store_id, model_version)
        print({"target": "REVENUE", **revenue_result})
        if (revenue_result.get("reason") == "insufficient_history"
                and _never_trained(store_id, "REVENUE")):
            # A store set to Open in store settings goes straight to `ready`,
            # skipping `warming_up`, so a new store lands here with weeks of
            # sales, not 60 days. Van Nuys and Glendale did, and every nightly
            # since 2026-10-29 failed on them. Waiting for history is not a
            # failure; operator_gate_check Gate 1 reports it as such. Only
            # while the store has never trained: see `_never_trained`.
            print({"phase": "LIFECYCLE", "store_id": store_id, "stage": "ready",
                   "target": "REVENUE", "action": "waiting_for_history"})
        elif not revenue_result.get("ok"):
            failures += 1
        failures += _run_full_pipeline_for_store(store_id, model_version)

    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
