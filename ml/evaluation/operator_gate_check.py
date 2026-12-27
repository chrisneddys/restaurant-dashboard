"""Phase 1 Weeks 1–4 operator-gate daily check.

Run this each morning during the 7-day observation window:

    python -m ml.evaluation.operator_gate_check
    python -m ml.evaluation.operator_gate_check --as-of 2026-05-14

Prints a per-gate verdict and exits 0 if all gates pass for the trailing
window, 1 otherwise. Reads from `MlForecastEvaluation` and `MlTrainingRun`
populated by the nightly batch.

With `--as-of YYYY-MM-DD` the gates are evaluated *as if* it were that date:
queries that previously referenced `CURRENT_DATE` / `NOW()` are bound on the
supplied target date instead. No JobRun row is written in that mode — it is
verification-only. Gate 4 (reconciliation) is point-in-time only and applies
today's snapshot to every historical date (we do not store reconciliation
history); the as-of header surfaces this.

Gates (from `docs/superpowers/plans/2026-05-12-...`, Task 13):

  Gate 1 — Eval rows for the target date
      Each (active store × target) wrote at least one MlForecastEvaluation
      row whose windowEnd = target_date - 1. Missing rows mean the nightly
      job failed for that store/target, or reconciliation hasn't caught up.
      A pair with no SUCCEEDED training at all is only excused when its store
      is not yet `ready`; a `ready` store that stopped training fails.

  Gate 2 — Seasonal-naive gate recorded
      Every target the promotion gate applies to (REVENUE, BUSY_HOURS) that
      trained in the last 7 days recorded its decision on
      MlTrainingRun.errorMessage. Silence from a target that trained means
      the gate isn't being persisted (regression). MENU_ITEM is outside the
      gate by design and is reported, not judged.

  Gate 3 — Empirical 80% coverage for REVENUE
      Measured coverage of the CURRENT model generation's reconciled forecasts
      (see `_post_epoch_coverage`) lands in [0.78, 0.82]. Wider acceptance band
      [0.75, 0.85] is "ship anyway, note"; outside [0.75, 0.85] means MAPIE
      calibration is broken. The 7-day windowEnd query still selects which
      stores have an opinion to report, and its pooled average is the fallback
      until the current generation has reconciled anything.

  Gate 4 — Reconciliation still healthy
      Re-runs the audit and confirms all three forecast tables remain >= 80%.
"""

from __future__ import annotations
import argparse
import sys
import time
import traceback
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any

from psycopg2.extras import Json

from ml.db import connect, cuid_like
from ml.evaluation.audit import fetch_reconciliation_rows, summarize_reconciliation
from ml.evaluation.horizon_calibration import CALIBRATION_EPOCH
from ml.features.closed_days import not_a_full_day_sql


_JOB_NAME = "ml.operator-gate-check"
_COVERAGE_TARGET_LOW = 0.78
_COVERAGE_TARGET_HIGH = 0.82
_COVERAGE_ACCEPT_LOW = 0.75
_COVERAGE_ACCEPT_HIGH = 0.85
_WINDOW_DAYS = 7
# Minimum reconciled observations behind a coverage statistic before we trust
# the band check. At p=0.80 and N=8 the 95% Wilson CI is ~[0.55, 0.96] — well
# wider than the [0.75, 0.85] accept band, so the gate would flag normal
# warm-up noise as miscalibration. With N=14+ the CI tightens enough to catch
# a real drop in coverage without false positives during bootstrap.
_COVERAGE_MIN_SAMPLE = 14
#: First nightly run whose ranges come from `ml.models.recent_pattern`, which
#: measures them on its own latest weeks (first 2026-12-24, sales re-sized to
#: eight weeks before the next run).
#:
#: Gate 3 judges what the ranges being made NOW cover. Every range since August
#: stayed in its average, over 900 of them made under the old widen-only rule,
#: so it read 0.88 however good the new ones were and would have for months.
#: Move this date whenever the way ranges are sized changes.
_BAND_EPOCH = "2026-12-25"


_VERDICT_GATE_NAMES = (
    "gate1_eval_rows_today",
    "gate2_seasonal_naive_fired",
    "gate3_revenue_coverage",
    "gate4_reconciliation_health",
)


def _persist_daily_verdicts(target_date: date, verdicts: dict[str, tuple[bool, str]]) -> None:
    """Upsert one OperatorGateDailyVerdict row per (verdictDate, gateName).

    Called both for today's run and for `--as-of` historical replays — the W11
    quality panel reads from this table instead of JobRun.status.
    """
    sql = '''
        INSERT INTO "OperatorGateDailyVerdict"
            (id, "verdictDate", "gateName", passed, detail, "computedAt")
        VALUES (%s, %s, %s, %s, %s, NOW())
        ON CONFLICT ("verdictDate", "gateName") DO UPDATE SET
            passed = EXCLUDED.passed,
            detail = EXCLUDED.detail,
            "computedAt" = EXCLUDED."computedAt"
    '''
    with connect() as conn, conn.cursor() as cur:
        for gate_name, (passed, detail) in verdicts.items():
            cur.execute(sql, (cuid_like(), target_date, gate_name, passed, detail))


def _open_job_run() -> str:
    run_id = cuid_like()
    with connect() as conn, conn.cursor() as cur:
        cur.execute(
            '''
            INSERT INTO "JobRun" (id, "jobName", "triggeredBy", status, metadata)
            VALUES (%s, %s, 'github-actions', 'RUNNING'::"JobStatus", %s)
            ''',
            (run_id, _JOB_NAME, Json({"windowDays": _WINDOW_DAYS, "date": date.today().isoformat()})),
        )
    return run_id


def _close_job_run(
    run_id: str,
    *,
    status: str,
    duration_ms: int,
    metadata: dict[str, Any],
    error: BaseException | None = None,
) -> None:
    message = str(error)[:4000] if error else None
    stack = traceback.format_exc()[:8000] if error else None
    with connect() as conn, conn.cursor() as cur:
        cur.execute(
            '''
            UPDATE "JobRun"
            SET status = %s::"JobStatus",
                "completedAt" = CURRENT_TIMESTAMP,
                "durationMs" = %s,
                "rowsWritten" = %s,
                metadata = %s,
                "errorMessage" = %s,
                "errorStack" = %s
            WHERE id = %s
            ''',
            (
                status,
                duration_ms,
                1 if status == "SUCCESS" else 0,
                Json(metadata),
                message,
                stack,
                run_id,
            ),
        )


def _schema_ready(conn) -> bool:
    with conn.cursor() as cur:
        cur.execute("SELECT to_regclass('\"MlForecastEvaluation\"') IS NOT NULL")
        (ready,) = cur.fetchone()
    return bool(ready)


#: What `ml.run_nightly.main` trains at each lifecycle stage. pre_open stores
#: are skipped outright; warming_up stores get REVENUE only (native, so the
#: warming_up -> ready gate has something to evaluate); ready stores get
#: everything. Mirrors the stage branching at the foot of `main()`.
_STAGE_TARGETS: dict[str, tuple[str, ...]] = {
    "pre_open": (),
    "warming_up": ("REVENUE",),
    "ready": ("REVENUE", "BUSY_HOURS", "MENU_ITEM"),
}


def _expects_training(stage: str | None, target: str) -> bool:
    """Whether main() trains `target` for a store at `stage`.

    An unrecognised stage is read as `ready` — a stage added to the schema
    without being added here should make the gate noisy, not silent, since
    silence is the failure this gate was built to end.
    """
    expected = _STAGE_TARGETS.get(stage or "", _STAGE_TARGETS["ready"])
    return target in expected


def gate1_eval_rows_today(conn, target_date: date) -> tuple[bool, str]:
    """Each trainable (active store × MlTarget) wrote at least one row with
    windowEnd = target_date - 1.

    A pair is "trainable" if it has at least one SUCCEEDED MlTrainingRun in
    the trailing _WINDOW_DAYS ending at target_date. A pair with none is read
    against what `ml.run_nightly.main` actually trains at that store's
    lifecycle stage (_STAGE_TARGETS), because the two cases are opposite:

      - main() does not train that pair at that stage. The absence is the
        design. Skipped, and counted in the detail so it stays visible.
      - main() does train it. The absence means the nightly job is failing
        for that pair — the outage this gate exists to catch — and it fails
        the gate.

    Until 2026-09-19 both cases took the skip path, so a ready store that
    silently stopped training was reported and passed anyway. Reading the
    stage as a bare `ready` / not-`ready` split fixed that for ready stores
    and left the same hole one stage down: main() trains REVENUE for a
    warming_up store, so a warming_up store whose revenue training stopped
    was still skipped. The expectation is per (stage, target), not per store.
    """
    window_end = target_date - timedelta(days=1)
    train_cutoff = target_date - timedelta(days=_WINDOW_DAYS)
    with conn.cursor() as cur:
        cur.execute(
            '''
            WITH trainable AS (
                SELECT DISTINCT scope AS "storeId", target
                FROM "MlTrainingRun"
                WHERE status = 'SUCCEEDED'
                  AND "startedAt" >= %s
                  AND "startedAt" <= %s + INTERVAL '1 day'
            ),
            -- Runs that DID happen and reported there was not enough data
            -- to fit on. The nightly job is working in that case; the
            -- store simply has no history yet. Without this, such a pair
            -- reads exactly like one the job never touched.
            thin AS (
                SELECT DISTINCT scope AS "storeId", target
                FROM "MlTrainingRun"
                WHERE status <> 'SUCCEEDED'
                  AND "startedAt" >= %s
                  AND "startedAt" <= %s + INTERVAL '1 day'
                  AND ("errorMessage" ILIKE '%%insufficient!_history%%' ESCAPE '!'
                    OR "errorMessage" ILIKE '%%insufficient!_hourly!_history%%' ESCAPE '!'
                    OR "errorMessage" ILIKE '%%no!_items!_in!_lookback%%' ESCAPE '!')
                  -- Only a pair that has never trained. One that trained
                  -- before and now reads short is losing data, the same rule
                  -- as `ml.run_nightly._never_trained`.
                  AND NOT EXISTS (
                      SELECT 1 FROM "MlTrainingRun" ok
                      WHERE ok.scope = "MlTrainingRun".scope
                        AND ok.target = "MlTrainingRun".target
                        AND ok.status = 'SUCCEEDED'
                  )
            ),
            -- Nothing to grade yet: the pair's first forecast ever was made
            -- after the graded day, or the store was shut or cut short that day.
            ungraded AS (
                SELECT scope AS "storeId", target
                FROM "MlTrainingRun"
                WHERE status = 'SUCCEEDED'
                GROUP BY scope, target
                HAVING MIN("startedAt")::date > %s
                UNION
                SELECT c."storeId", t.target
                FROM (SELECT "storeId", "businessDate" FROM "CheckClosure"
                      UNION
                      SELECT "storeId", "businessDate" FROM "EarlyClose") c
                CROSS JOIN (VALUES ('REVENUE'::"MlTarget"),
                                   ('BUSY_HOURS'::"MlTarget"),
                                   ('MENU_ITEM'::"MlTarget")) AS t(target)
                WHERE c."businessDate" = %s
            )
            SELECT s.id AS "storeId", s.name, t.target,
                   COUNT(e.id) AS rows_today,
                   (tr."storeId" IS NOT NULL) AS is_trainable,
                   s."lifecycleStage"::text AS stage,
                   (th."storeId" IS NOT NULL) AS is_thin,
                   (ug."storeId" IS NOT NULL) AS is_ungraded
            FROM "Store" s
            CROSS JOIN (VALUES ('REVENUE'::"MlTarget"),
                               ('BUSY_HOURS'::"MlTarget"),
                               ('MENU_ITEM'::"MlTarget")) AS t(target)
            LEFT JOIN "MlForecastEvaluation" e
              ON e."storeId" = s.id AND e.target = t.target
              AND e."windowEnd" = %s
            LEFT JOIN trainable tr
              ON tr."storeId" = s.id AND tr.target = t.target
            LEFT JOIN thin th
              ON th."storeId" = s.id AND th.target = t.target
            LEFT JOIN ungraded ug
              ON ug."storeId" = s.id AND ug.target = t.target
            WHERE s."isActive" = true
            GROUP BY 1, 2, 3, tr."storeId", s."lifecycleStage", th."storeId", ug."storeId"
            ORDER BY 2, 3
            ''',
            (
                train_cutoff, target_date, train_cutoff, target_date,
                window_end, window_end, window_end,
            ),
        )
        rows = cur.fetchall()

    if not rows:
        return False, "no active stores"

    lines = []
    missing = []
    untrained = []
    skipped = 0
    for _, name, target, count, is_trainable, stage, is_thin, is_ungraded in rows:
        if not is_trainable:
            if is_thin:
                # The job ran and said there was not enough history to fit on.
                # A store under `recent_pattern.MIN_OPEN_DAYS` open days has no
                # forecast, so a new one produces ten days of these;
                # failing on them would light the gate red nightly for that
                # whole period — the guaranteed-to-fail noise the skip exists
                # to avoid. The same shape hits MENU_ITEM at a ready store
                # whose lookback holds no items.
                lines.append(
                    f"  {name:<24} {target:<11} not enough history yet "
                    f"(stage `{stage}`)"
                )
                skipped += 1
            elif _expects_training(stage, target):
                # main() trains this pair at this stage, so no SUCCEEDED run
                # is the nightly job failing for it — the exact outage this
                # gate exists to catch. Skipping it was silent: the gate
                # reported the line and still passed.
                lines.append(
                    f"  {name:<24} {target:<11} NO SUCCEEDED training in "
                    f"{_WINDOW_DAYS}d (stage `{stage}`)"
                )
                untrained.append((name, target))
            else:
                # main() does not train this pair at this stage, so demanding
                # rows would be guaranteed-to-fail noise.
                lines.append(
                    f"  {name:<24} {target:<11} not trained (stage `{stage}`)"
                )
                skipped += 1
        elif count == 0 and is_ungraded:
            lines.append(
                f"  {name:<24} {target:<11} nothing to grade (new forecast, or shut or cut short that day)"
            )
        else:
            lines.append(f"  {name:<24} {target:<11} {count} rows")
            if count == 0:
                missing.append((name, target))
    detail = "\n".join(lines)
    if skipped:
        detail = f"{detail}\n  ({skipped} pair(s) skipped — not trained at that stage)"
    if untrained:
        return False, (
            f"{len(untrained)} expected (store, target) pair(s) have no "
            f"SUCCEEDED training in {_WINDOW_DAYS}d\n{detail}"
        )
    if missing:
        return False, f"{len(missing)} trainable (store, target) pairs missing for windowEnd={window_end}\n{detail}"
    return True, detail


#: Targets whose runs record how they compare with seasonal-naive. MENU_ITEM is
#: deliberately outside: one run covers 30 items. Counting its runs as
#: unmentioned printed a permanent `MENU_ITEM 0/N` that described the design,
#: not a fault.
_GATED_TARGETS = ("BUSY_HOURS", "REVENUE")


def gate2_seasonal_naive_fired(conn, target_date: date) -> tuple[bool, str]:
    """Every gated target that trained in the window recorded its promotion
    decision on MlTrainingRun.errorMessage.

    Accepts either 'seasonal-naive' (post-fix label, commit 19b6be4) or
    'vs naive' (pre-fix label). Both indicate the seasonal-naive baseline
    gate was evaluated during that training run — the fix in 19b6be4 was
    purely a label-format change in promotion.decide_promotion's reason
    string, not a behavioral change to the gate itself.

    Two things changed here on 2026-09-19, after this gate had been red since
    09-14 with `0/8 runs mention seasonal-naive` on every target:

      - `run_nightly` only wrote the decision when the gate REJECTED, so a
        window in which every model was promoted — the healthy case — left
        every errorMessage NULL and read exactly like a window in which the
        gate never ran. It now records the decision on both branches, which
        is what makes this gate's question answerable at all.
      - The verdict was `any(mentions > 0)` across all targets, so one gated
        target still reporting could mask the other going silent. Each gated
        target that trained must now account for itself.
    """
    cutoff = target_date - timedelta(days=_WINDOW_DAYS)
    with conn.cursor() as cur:
        cur.execute(
            '''
            SELECT target,
                   COUNT(*) FILTER (
                     WHERE "errorMessage" ILIKE %s
                        OR "errorMessage" ILIKE %s
                   ) AS naive_mentions,
                   COUNT(*) AS total_runs
            FROM "MlTrainingRun"
            WHERE "startedAt" >= %s
              AND "startedAt" <= %s + INTERVAL '1 day'
            GROUP BY 1
            ORDER BY 1
            ''',
            ("%seasonal-naive%", "%vs naive%", cutoff, target_date),
        )
        rows = cur.fetchall()

    if not rows:
        return False, f"no MlTrainingRun rows in [{cutoff}, {target_date}]"

    lines = []
    silent = []
    gated_runs = 0
    for target, naive, total in rows:
        if str(target) not in _GATED_TARGETS:
            lines.append(f"  {target:<11} {total} runs (not gated by design)")
            continue
        gated_runs += total
        lines.append(f"  {target:<11} {naive}/{total} runs recorded the gate")
        if total > 0 and naive == 0:
            silent.append(str(target))

    detail = "\n".join(lines)
    if silent:
        return False, (
            f"{', '.join(silent)} trained but recorded no promotion decision\n{detail}"
        )
    if not gated_runs:
        # Before the per-target rewrite the verdict was `any(naive > 0)`, which
        # this case failed. Reporting it as healthy would mean a window holding
        # nothing but MENU_ITEM rows — no revenue or busy-hours training at all
        # — passed the gate that exists to notice exactly that kind of silence.
        return False, (
            f"no {' or '.join(_GATED_TARGETS)} runs at all in "
            f"[{cutoff}, {target_date}]\n{detail}"
        )
    return True, detail


@dataclass(frozen=True)
class CoverageVerdict:
    """One store's line in the Gate 3 report, and whether it was band-checked."""

    line: str
    counted: bool
    strict_ok: bool
    accept_ok: bool


def classify_coverage_row(
    name: str,
    avg_cov: float,
    rows: int,
    max_sample: int | None,
    post_epoch_obs: int,
) -> CoverageVerdict:
    """Decide whether one store's pooled coverage number may be band-checked.

    Two independent reasons to defer, both about the statistic being too thin
    to carry a verdict rather than about the model being fine:

    `max_sample` — total reconciled observations behind the number. At p=0.80
    and N=8 the 95% Wilson CI is ~[0.55, 0.96], wider than the accept band
    itself, so a healthy model would be flagged routinely.

    `post_epoch_obs` — how many different sales days the CURRENT ranges have
    been judged on. The evaluator pools a trailing 35-day window
    across every model that ran in it, so after a model changes, the number
    keeps describing the retired one for weeks. On 2026-08-19 two forecast
    bugs were fixed; the following days' coverage of 0.615-0.692 was measured
    over 26 observations of which 2 came from the fixed model. Calling that
    BROKEN blames the new model for the old one's intervals, and it is the
    same era `horizon_calibration.CALIBRATION_EPOCH` already refuses to
    calibrate on.

    Deferral keeps the number visible in the report — it is not suppression,
    and it ends by itself as the new generation reconciles.
    """
    if max_sample is None or max_sample < _COVERAGE_MIN_SAMPLE:
        return CoverageVerdict(
            line=f"  {name:<24} {avg_cov:.3f} over {rows} rows (max n={max_sample}) — warming up",
            counted=False,
            strict_ok=True,
            accept_ok=True,
        )

    if post_epoch_obs < _COVERAGE_MIN_SAMPLE:
        return CoverageVerdict(
            line=(
                f"  {name:<24} {avg_cov:.3f} over {rows} rows (n={max_sample}, "
                f"only {post_epoch_obs} sales days judged since {_BAND_EPOCH}) "
                f"— warming up"
            ),
            counted=False,
            strict_ok=True,
            accept_ok=True,
        )

    strict_ok = _COVERAGE_TARGET_LOW <= avg_cov <= _COVERAGE_TARGET_HIGH
    accept_ok = _COVERAGE_ACCEPT_LOW <= avg_cov <= _COVERAGE_ACCEPT_HIGH
    verdict = "OK" if strict_ok else ("drift" if accept_ok else "BROKEN")
    return CoverageVerdict(
        line=f"  {name:<24} {avg_cov:.3f} over {rows} rows (n={max_sample}) — {verdict}",
        counted=True,
        strict_ok=strict_ok,
        accept_ok=accept_ok,
    )


def _post_epoch_coverage(conn) -> dict[str, tuple[int, float | None, int]]:
    """Measured 80% interval coverage per store, over reconciled REVENUE
    forecasts produced by the CURRENT model generation.

    This is the number Gate 3 judges, and it is deliberately not
    `MlForecastEvaluation.intervalCoverage80`. Each of those evaluator rows
    pools a trailing 35-day window, and the gate then averaged across every
    horizon and every model version whose windowEnd landed in the last 7 days
    — on 2026-08-27 that was eight model versions spanning both sides of
    CALIBRATION_EPOCH. It reported 0.891 and called Hollywood BROKEN while the
    live model's own reconciled forecasts covered 0.803 over 61 observations,
    dead centre of the target band.

    The epoch was already threaded into whether a store may be judged; this
    threads it into what gets judged, which is the half that was missing.

    Pooled across horizons, because that is what there is: coverage does vary
    with horizon (h=0 ran ~0.70 against h>=8 near 1.00 under the old flat
    widening, which is what `horizon_calibration` exists to fix), but only 21
    post-epoch rows carry a `horizonDay` at all. A per-horizon band on n=1..6
    would be noise. Revisit once the typed rows outnumber the untyped ones.

    Only ranges made since `_BAND_EPOCH`. The third figure is how many
    different DAYS those ranges are about: one sales day is judged by up to 14
    ranges at once, and they are all right or all wrong together, so it is
    days, not rows, that say whether there is enough to judge.

    Native rows only. Transfer rows are Hollywood's model scaled to a store
    that was warming up; they say nothing about the store's own model. Van
    Nuys went straight to `ready` from store settings with 67 reconciled
    transfer rows at 0.552 coverage and no native model at all yet, so Gate 3
    called a model that does not exist BROKEN (2026-11-16 check).
    With them out, such a store reads "warming up" until its own model has
    reconciled _COVERAGE_MIN_SAMPLE days.

    Days the store was closed or cut short are left out (#550): with 14 days to
    judge, each would move the figure about 7 points and say nothing about the
    ranges.
    """
    with conn.cursor() as cur:
        cur.execute(
            f'''
            SELECT s.name,
                   COUNT(*),
                   AVG(CASE WHEN f."actualRevenue" BETWEEN f.p10 AND f.p90
                            THEN 1.0 ELSE 0.0 END),
                   COUNT(DISTINCT f."forecastDate")
            FROM "ForecastDailyRevenue" f
            JOIN "Store" s ON s.id = f."storeId"
            WHERE f."hourBucket" = 0
              AND f."forecastSource" = 'native'
              AND f."actualRevenue" IS NOT NULL
              AND f.p10 IS NOT NULL
              AND f.p90 IS NOT NULL
              AND f."generatedAt" >= %s::date
              AND NOT {not_a_full_day_sql('f."storeId"', 'f."forecastDate"')}
            GROUP BY 1
            ''',
            (max(CALIBRATION_EPOCH, _BAND_EPOCH),),
        )
        return {
            name: (int(n), None if cov is None else float(cov), int(days))
            for name, n, cov, days in cur.fetchall()
        }


def gate3_revenue_coverage(conn, target_date: date) -> tuple[bool, str, bool]:
    """Per-store mean intervalCoverage80 for REVENUE over the 7 days
    ending at target_date.

    Returns (strict_pass, detail, accept_band_pass). See `classify_coverage_row`
    for the two ways a store can be deferred as "warming up" instead of
    band-checked.
    """
    window_lo = target_date - timedelta(days=_WINDOW_DAYS)
    window_hi = target_date - timedelta(days=1)
    with conn.cursor() as cur:
        cur.execute(
            '''
            SELECT s.name,
                   AVG(e."intervalCoverage80") AS avg_cov,
                   COUNT(*) AS rows,
                   MAX(e."sampleSize") AS max_sample
            FROM "MlForecastEvaluation" e
            JOIN "Store" s ON s.id = e."storeId"
            WHERE e.target = 'REVENUE'
              AND e."windowEnd" BETWEEN %s AND %s
              AND e."intervalCoverage80" IS NOT NULL
            GROUP BY 1
            ORDER BY 1
            ''',
            (window_lo, window_hi),
        )
        rows = cur.fetchall()

    if not rows:
        return False, f"no REVENUE coverage data with windowEnd in [{window_lo}, {window_hi}]", False

    post_epoch = _post_epoch_coverage(conn)

    lines = []
    strict_pass = True
    accept_pass = True
    warming_up_count = 0
    evaluated_count = 0
    for name, avg_cov, count, _pooled_sample in rows:
        epoch_n, epoch_cov, epoch_days = post_epoch.get(name, (0, None, 0))
        # The evaluator's pooled average still sets the line when the current
        # generation has nothing to say yet; once it does, its own measured
        # coverage is what gets band-checked.
        judged_cov = epoch_cov if epoch_cov is not None else float(avg_cov)
        verdict = classify_coverage_row(
            name, judged_cov, int(count), epoch_n, epoch_days
        )
        lines.append(verdict.line)
        if not verdict.counted:
            warming_up_count += 1
            continue
        evaluated_count += 1
        strict_pass = strict_pass and verdict.strict_ok
        accept_pass = accept_pass and verdict.accept_ok

    detail = "\n".join(lines)
    if evaluated_count == 0:
        # Every store still warming up — pass silently rather than alarming.
        detail = f"{detail}\n  ({warming_up_count} store(s) warming up — need n>={_COVERAGE_MIN_SAMPLE} reconciled obs)"
        return True, detail, True
    return strict_pass, detail, accept_pass


def gate4_reconciliation_health() -> tuple[bool, str]:
    """Re-run the audit — all three forecast tables must remain >= 80%.

    Point-in-time only: reads current reconciliation status from the forecast
    tables. When called via --as-of, the same snapshot is applied to every
    historical date (we do not store reconciliation history).
    """
    rows = fetch_reconciliation_rows()
    summary = summarize_reconciliation(rows)
    lines = []
    all_pass = True
    for table, cov in summary.items():
        status = "OK" if cov["passes_80pct_gate"] else "FAIL"
        lines.append(
            f"  {table:<24} {cov['reconciled']}/{cov['total']} "
            f"({cov['coverage_pct']}%) — {status}"
        )
        if not cov["passes_80pct_gate"]:
            all_pass = False
    return all_pass, "\n".join(lines)


def _run_checks(target_date: date) -> tuple[int, dict[str, Any]]:
    is_as_of = target_date != date.today()
    print("=== Phase 1 Weeks 1–4 — Operator Gate Daily Check ===")
    print(f"Date: {target_date.isoformat()}" + ("  (as-of mode)" if is_as_of else ""))
    print()

    with connect() as conn:
        if not _schema_ready(conn):
            print("schema not ready — skipping gates (MlForecastEvaluation table absent)")
            return 0, {
                "date": target_date.isoformat(),
                "windowDays": _WINDOW_DAYS,
                "schemaReady": False,
                "overallPass": True,
            }
        g1_pass, g1_detail = gate1_eval_rows_today(conn, target_date)
        g2_pass, g2_detail = gate2_seasonal_naive_fired(conn, target_date)
        g3_strict, g3_detail, g3_accept = gate3_revenue_coverage(conn, target_date)

    g4_pass, g4_detail = gate4_reconciliation_health()

    def section(name: str, ok: bool, detail: str, note: str = "") -> None:
        marker = "PASS" if ok else "FAIL"
        suffix = f" ({note})" if note else ""
        print(f"[{marker}] {name}{suffix}")
        print(detail)
        print()

    section("Gate 1 — MlForecastEvaluation rows for windowEnd=target-1", g1_pass, g1_detail)
    section("Gate 2 — Seasonal-naive gate has fired (7d)", g2_pass, g2_detail)

    g3_note = ""
    if not g3_strict and g3_accept:
        g3_note = "in [0.75, 0.85] accept band but outside [0.78, 0.82] target"
    section(
        "Gate 3 — 80% interval coverage for REVENUE (7d avg)",
        g3_strict or g3_accept,
        g3_detail,
        g3_note,
    )
    g4_note = "snapshot-only — applied to as-of date" if is_as_of else ""
    section("Gate 4 — Reconciliation coverage holds", g4_pass, g4_detail, g4_note)

    overall = g1_pass and g2_pass and (g3_strict or g3_accept) and g4_pass
    print("OVERALL:", "PASS — observation continues" if overall else "FAIL — investigate")

    # W11: persist per-gate verdicts for the quality panel streak counter.
    try:
        _persist_daily_verdicts(target_date, {
            "gate1_eval_rows_today":      (g1_pass, g1_detail),
            "gate2_seasonal_naive_fired": (g2_pass, g2_detail),
            "gate3_revenue_coverage":     (g3_strict or g3_accept, g3_detail),
            "gate4_reconciliation_health": (g4_pass, g4_detail),
        })
    except Exception as exc:  # pylint: disable=broad-except
        # Non-blocking: the dashboard streak might lag a day, but the run still exits cleanly.
        print(f"warning: failed to persist daily verdicts: {exc}")

    metadata = {
        "date": target_date.isoformat(),
        "windowDays": _WINDOW_DAYS,
        "gate1EvalRowsToday": g1_pass,
        "gate2SeasonalNaiveFired": g2_pass,
        "gate3RevenueCoverageStrict": g3_strict,
        "gate3RevenueCoverageAcceptBand": g3_accept,
        "gate4ReconciliationHealthy": g4_pass,
        "overallPass": overall,
    }
    return (0 if overall else 1), metadata


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="ML operator gate daily check")
    parser.add_argument(
        "--as-of",
        dest="as_of",
        type=lambda s: date.fromisoformat(s),
        default=None,
        help="Evaluate gates as-of YYYY-MM-DD (verification only; no JobRun row written)",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = _parse_args(argv)
    target_date = args.as_of or date.today()
    is_as_of = args.as_of is not None

    if is_as_of:
        # Verification-only path: no JobRun side effects.
        exit_code, _ = _run_checks(target_date)
        return exit_code

    job_run_id = _open_job_run()
    started = time.monotonic()
    try:
        exit_code, metadata = _run_checks(target_date)
        _close_job_run(
            job_run_id,
            status="SUCCESS" if exit_code == 0 else "FAILURE",
            duration_ms=int((time.monotonic() - started) * 1000),
            metadata=metadata,
        )
        return exit_code
    except Exception as err:
        _close_job_run(
            job_run_id,
            status="FAILURE",
            duration_ms=int((time.monotonic() - started) * 1000),
            metadata={
                "date": target_date.isoformat(),
                "windowDays": _WINDOW_DAYS,
                "overallPass": False,
            },
            error=err,
        )
        raise


if __name__ == "__main__":
    raise SystemExit(main())
