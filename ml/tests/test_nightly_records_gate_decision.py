"""What each target's nightly run serves, and what it writes down about it.

Gate 2 of the operator check counts MlTrainingRun rows whose errorMessage
mentions the seasonal-naive comparison. `run_nightly` once wrote it only when
the comparison was lost, so a healthy window read exactly like one in which it
never ran, and the check failed daily for the second half of September 2026.
Every REVENUE and BUSY_HOURS run must therefore record it, whatever it served.
"""
from __future__ import annotations

import datetime as dt
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import pandas as pd
import pytest

from ml import run_nightly as rn

TODAY = dt.date(2026, 8, 17)
DAYS = pd.date_range("2026-07-06", "2026-08-16", freq="D")
HISTORY = pd.DataFrame({
    "date": DAYS, "revenue": 1000.0 + 50 * np.sin(np.arange(len(DAYS))),
})


@pytest.fixture
def nightly(monkeypatch):
    """The nightly with the database replaced by one made-up store."""
    for cached in (rn._history, rn._shared_shape, rn._store_pattern, rn._early_closes):
        cached.cache_clear()
    runs = SimpleNamespace(
        closed=None, rows={}, versions=[], model=None, history=HISTORY, shut=frozenset(), early={}
    )
    monkeypatch.setattr(rn, "_store_today", lambda: TODAY)
    monkeypatch.setattr(rn, "load_daily_revenue", lambda store_id: runs.history)
    monkeypatch.setattr(rn, "load_account_store_ids", lambda store_id: (store_id,))
    monkeypatch.setattr(rn, "load_closed_days", lambda store_id, today: runs.shut)
    monkeypatch.setattr(rn, "load_early_closes", lambda store_id: runs.early)
    monkeypatch.setattr(rn, "load_hourly_orders", lambda store_id: _hourly())
    monkeypatch.setattr(rn, "_open_run", lambda target, scope, version: "run-1")
    monkeypatch.setattr(
        rn, "_set_run_model", lambda run_id, version, kind: setattr(runs, "model", kind)
    )
    monkeypatch.setattr(rn, "_close_run", lambda run_id, **kw: setattr(runs, "closed", kw))

    def write(kind):
        def _write(*args):
            runs.versions.append(args[-2])
            runs.rows.setdefault(kind, []).extend(args[-1])
            return len(args[-1])
        return _write

    monkeypatch.setattr(rn, "_write_revenue_forecasts", write("revenue"))
    monkeypatch.setattr(rn, "_write_menu_item_forecasts", write("items"))
    monkeypatch.setattr(rn, "_write_hourly_order_forecasts", write("hours"))
    yield runs
    for cached in (rn._history, rn._shared_shape, rn._store_pattern, rn._early_closes):
        cached.cache_clear()


VERSION = "xgboost-abc1234-20260817-1100"


def test_revenue_serves_the_pattern_and_records_the_comparison(nightly):
    result = rn.run_revenue_for_store("store-a", VERSION)

    assert result["ok"] and result["rows_written"] == 14
    assert nightly.closed["status"] == "SUCCEEDED"
    assert "vs seasonal-naive 0." in nightly.closed["error"]
    assert "history too short" in nightly.closed["error"]
    # The monitoring page reads the date out of this string.
    assert set(nightly.versions) == {"recent-pattern-abc1234-20260817-1100"}


def test_short_history_is_recorded_as_waiting(nightly):
    nightly.history = HISTORY.tail(9)
    assert rn.run_revenue_for_store("store-a", VERSION)["reason"] == "insufficient_history"
    assert nightly.closed["error"] == "insufficient_history"
    assert not nightly.rows


@pytest.mark.parametrize("theirs, wins", [(0.094, True), (0.096, False)])
def test_the_challenger_must_win_by_the_margin(nightly, theirs, wins):
    with patch.object(rn, "CHALLENGER_MIN_DAYS", 30), \
         patch.object(rn.recent_pattern, "challenger_wapes", return_value=(0.10, theirs)):
        won, note = rn._challenger_wins("store-a")
    assert won is wins
    assert "xgboost 0.09" in note


def test_a_winning_challenger_is_served_and_still_shut_on_closed_days(nightly):
    shut = dt.date(2026, 8, 19)
    nightly.shut = frozenset({shut})
    trained = SimpleNamespace(mape=0.08, mae=90.0, sample_size=300, flavor="baseline")
    rows = [
        rn.recent_pattern.RevenueForecastRow(TODAY + dt.timedelta(days=i), i + 1, 900.0, 800.0, 990.0)
        for i in range(14)
    ]
    # A reason that never says "naive", as `select_with_gate` can give.
    with patch.object(rn, "_challenger_wins", return_value=(True, "xgboost closer")), \
         patch.object(rn, "train_revenue", return_value=trained), \
         patch.object(rn, "_select_result", return_value=(trained, "enriched_skipped", "none")), \
         patch.object(rn, "load_horizon_widths", return_value={}), \
         patch.object(rn, "forecast_revenue", return_value=rows):
        assert rn.run_revenue_for_store("store-a", VERSION)["ok"]

    assert nightly.model == rn.MODEL_TYPE
    assert "seasonal-naive" in nightly.closed["error"]
    zero = [r.forecast_date for r in nightly.rows["revenue"] if r.predicted_revenue == 0]
    assert zero == [shut]


def test_a_winner_that_cannot_be_served_falls_back_to_the_pattern(nightly):
    with patch.object(rn, "_challenger_wins", return_value=(True, "xgboost closer")), \
         patch.object(rn, "train_revenue", side_effect=RuntimeError("no weather")):
        result = rn.run_revenue_for_store("store-a", VERSION)
    assert result["ok"] and result["rows_written"] == 14
    assert nightly.model == rn.PATTERN_MODEL_TYPE
    assert "serving xgboost failed" in nightly.closed["error"]


def test_a_broken_challenger_does_not_cost_the_store_its_forecast(nightly):
    with patch.object(rn, "_challenger_wins", side_effect=RuntimeError("boom")):
        result = rn.run_revenue_for_store("store-a", VERSION)
    assert result["ok"] and result["rows_written"] == 14
    assert "xgboost failed" in nightly.closed["error"]


def _hourly() -> pd.DataFrame:
    return pd.DataFrame([
        {"date": d, "hour": h, "orders": 5.0 if 11 <= h <= 21 else 0.0}
        for d in DAYS for h in range(24)
    ])


def test_busy_hours_records_the_comparison(nightly):
    with patch.object(rn, "load_hourly_orders", return_value=_hourly()):
        result = rn.run_busy_hours_for_store("store-a", VERSION)
    assert result["ok"] and result["rows_written"] == 14 * 24
    assert "seasonal-naive" in nightly.closed["error"]


def _run_items(sold):
    with patch.object(rn, "load_top_items", return_value=["Fries", "Slider"]), \
         patch.object(rn, "load_item_quantities", return_value=sold):
        return rn.run_menu_items_for_store("store-a", VERSION)


def test_a_new_item_is_forecast_but_does_not_count_in_the_score(nightly):
    result = _run_items({
        "Fries": pd.Series(30.0, index=DAYS),
        "Slider": pd.Series(9.0, index=DAYS[-3:]),
        # On the menu and not a best seller: read, never forecast.
        "Shake": pd.Series(1.0, index=DAYS),
    })
    assert (result["ok"], result["items_forecast"], result["items_unscored"]) == (True, 2, 1)
    assert result["rows_written"] == 14
    assert nightly.closed["error"] is None


def test_a_menu_with_nothing_to_score_yet_still_succeeds(nightly):
    result = _run_items({"Fries": pd.Series(9.0, index=DAYS[-3:])})
    assert result["ok"] and result["avg_mape"] is None
    assert nightly.closed["status"] == "SUCCEEDED"
    assert nightly.closed["mape"] is None


def test_no_item_to_forecast_reads_as_waiting(nightly):
    assert _run_items({})["reason"] == "insufficient_history"
    # Gate 1 matches this text to say "not enough history yet".
    assert nightly.closed["error"].startswith("insufficient_history")


def test_items_that_cannot_be_written_are_a_failure_not_a_wait(nightly):
    with patch.object(rn, "_write_menu_item_forecasts", side_effect=RuntimeError("boom")):
        result = _run_items({"Fries": pd.Series(30.0, index=DAYS)})
    assert result["reason"] == "all_items_failed"


def test_one_night_reads_each_store_once(nightly):
    with patch.object(rn, "load_daily_revenue", return_value=HISTORY) as load, \
         patch.object(rn, "load_account_store_ids", return_value=("a", "b")), \
         patch.object(rn, "load_hourly_orders", return_value=_hourly()):
        for store in ("a", "b"):
            assert rn.run_revenue_for_store(store, VERSION)["ok"]
            assert rn.run_busy_hours_for_store(store, VERSION)["ok"]
    assert load.call_count == 2


def test_a_store_borrows_only_from_its_own_account():
    from ml.features import revenue

    with patch.object(revenue, "connect") as connect:
        cur = connect.return_value.__enter__.return_value.cursor.return_value.__enter__.return_value
        cur.fetchall.return_value = [("a",), ("b",)]
        assert revenue.load_account_store_ids("a") == ("a", "b")
        sql, params = cur.execute.call_args.args
    assert 'me."accountId" = s."accountId"' in sql
    assert params == ("a",)


def test_a_challenger_is_cut_to_the_hours_the_store_is_open():
    store = SimpleNamespace(open_share=lambda day: 0.5 if day == TODAY else 1.0)
    rows = [
        rn.recent_pattern.RevenueForecastRow(TODAY + dt.timedelta(days=i), i + 1, 900.0, 800.0, 990.0)
        for i in range(2)
    ]
    cut, whole = rn._to_open_hours(rows, store)
    assert (cut.predicted_revenue, cut.p10, cut.p90) == (450.0, 400.0, 495.0)
    assert whole is rows[1]


def test_only_closures_from_yesterday_on_are_read():
    from ml.features import closed_days

    with patch.object(closed_days, "connect") as connect:
        cur = connect.return_value.__enter__.return_value.cursor.return_value.__enter__.return_value
        cur.fetchall.return_value = [(dt.date(2026, 12, 25),)]
        assert closed_days.load_closed_days("a", TODAY) == {dt.date(2026, 12, 25)}
        sql, params = cur.execute.call_args.args
    assert '"businessDate" >= %s' in sql
    assert params == ("a", TODAY - dt.timedelta(days=1))
