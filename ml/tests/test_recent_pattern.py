"""The recent-pattern forecast: level x weekday x holiday, on made-up sales."""
from __future__ import annotations

import datetime as dt

import numpy as np
import pandas as pd
import pytest

from ml.models import recent_pattern as rp

FLAT = np.ones(7)
#: Monday first; averages 1.0.
WEEK = np.array([0.8, 0.8, 0.9, 0.9, 1.2, 1.3, 1.1])


def _history(start: str, days: int, level: float = 1000.0, noise: float = 0.0, seed: int = 1):
    dates = pd.date_range(start, periods=days, freq="D")
    wobble = np.random.default_rng(seed).normal(0.0, noise, days)
    return pd.DataFrame({
        "date": dates,
        "revenue": level * WEEK[dates.weekday] * (1 + wobble),
    })


def _store(history, *, prior=WEEK, effects=None, closed=(), early=None, hourly=None):
    store = rp.fit_store(
        history, prior=prior, effects=effects or {}, closed=closed, early=early or {},
        hourly=hourly,
    )
    assert store is not None
    return store


# 2026-04-13 .. 2026-08-02 holds Memorial Day and other holidays; the plain
# cases below use a stretch that ends clear of any.
HISTORY = _history("2026-07-06", 42)
LAST = dt.date(2026, 8, 16)
TODAY = dt.date(2026, 8, 17)


def _item(store, sold, name="Fries", **rest):
    """One item's (accuracy, rows). `rest` is what else the menu sold."""
    return rp.forecast_items(
        store, {name: sold, **rest}, names=[name], today=TODAY, horizon_days=7
    ).get(name, (None, []))


def test_ten_days_are_enough_and_fewer_are_not():
    assert rp.fit_store(_history("2026-07-06", 9), prior=FLAT, effects={}) is None
    young = _store(_history("2026-07-06", 10))
    assert len(young.revenue_rows(dt.date(2026, 7, 16), 14)) == 14


def test_empty_history_is_waiting_not_a_crash():
    empty = pd.DataFrame({"date": pd.to_datetime([]), "revenue": []})
    assert rp.fit_store(empty, prior=FLAT, effects={}) is None


def test_a_steady_store_is_predicted_exactly():
    rows = _store(HISTORY).revenue_rows(TODAY, 14)
    for row in rows:
        assert row.predicted_revenue == pytest.approx(1000 * WEEK[row.forecast_date.weekday()])
        assert row.p10 <= row.predicted_revenue <= row.p90


def test_a_new_store_leans_on_the_borrowed_week():
    """Four weeks of a flat store under a peaked prior land in between."""
    dates = pd.date_range("2026-07-06", periods=28, freq="D")
    flat = pd.DataFrame({"date": dates, "revenue": 1000.0})
    shape = _store(flat).pattern.weekday
    assert 1.0 < shape[5] < WEEK[5]


def test_the_level_follows_the_last_weeks():
    history = HISTORY.copy()
    history.loc[history.index[-14:], "revenue"] *= 1.5
    level = _store(history).pattern.level
    assert 1300 < level < 1500


def test_fourteen_days_from_today_even_when_the_newest_days_are_missing():
    rows = _store(HISTORY).revenue_rows(TODAY + dt.timedelta(days=2), 14)
    assert [r.forecast_date for r in rows] == [
        TODAY + dt.timedelta(days=2 + i) for i in range(14)
    ]
    assert rows[0].horizon == 3  # days since the last day anyone has seen


def test_never_predicts_a_day_that_is_already_known():
    rows = _store(HISTORY).revenue_rows(LAST, 14)
    assert rows[0].forecast_date == TODAY


def test_a_closed_day_is_zero_everywhere():
    closed = dt.date(2026, 8, 19)
    store = _store(HISTORY, closed={closed})
    row = next(r for r in store.revenue_rows(TODAY, 14) if r.forecast_date == closed)
    assert (row.predicted_revenue, row.p10, row.p90) == (0.0, 0.0, 0.0)
    assert row.attribution["groups"][-1]["label"] == "Store closed"

    sold = pd.Series(20.0, index=pd.DatetimeIndex(HISTORY["date"]))
    _, items = _item(store, sold)
    assert [r.predicted_qty == 0 for r in items] == [r.forecast_date == closed for r in items]

    _, hours = rp.forecast_hours(store, _hourly(HISTORY), today=TODAY, horizon_days=14)
    assert sum(r.predicted_orders for r in hours if r.forecast_date == closed) == 0


@pytest.mark.parametrize("closed", [(), (dt.date(2026, 9, 7),)])
def test_the_reasons_add_up_to_the_prediction(closed):
    history = _history("2026-07-20", 42)
    store = _store(history, effects={"labor_day": 1.2}, closed=closed)
    for row in store.revenue_rows(dt.date(2026, 8, 31), 14):
        total = row.attribution["base"] + sum(g["value"] for g in row.attribution["groups"])
        assert total == pytest.approx(row.predicted_revenue, abs=0.02)


def test_holidays_and_closures_do_not_move_the_ordinary_day():
    """Labor Day at triple, one unseen day and one shut day change nothing."""
    history = _history("2026-08-03", 42)
    plain = _store(history).pattern
    odd = history.copy()
    odd.loc[odd["date"] == "2026-09-07", "revenue"] *= 3
    odd.loc[odd["date"] == "2026-08-20", "revenue"] = 0.0
    odd.loc[odd["date"] == "2026-08-21", "revenue"] = np.nan
    assert _store(odd).pattern.level == pytest.approx(plain.level, rel=0.01)


def test_a_holiday_seen_once_keeps_half_its_effect():
    history = _history("2026-07-20", 56)
    history.loc[history["date"] == "2026-09-07", "revenue"] *= 1.4
    assert rp.holiday_effects({"a": history}, WEEK) == {"labor_day": pytest.approx(1.2, abs=0.01)}
    # Two stores agreeing keep two thirds.
    pooled = rp.holiday_effects({"a": history, "b": history}, WEEK)
    assert pooled["labor_day"] == pytest.approx(1 + 0.4 * 2 / 3, abs=0.01)


def test_a_small_or_shut_holiday_has_no_effect():
    history = _history("2026-07-20", 56)
    history.loc[history["date"] == "2026-09-07", "revenue"] *= 1.05
    assert rp.holiday_effects({"a": history}, WEEK) == {}
    history.loc[history["date"] == "2026-09-07", "revenue"] = 0.0
    assert rp.holiday_effects({"a": history}, WEEK) == {}


def test_the_borrowed_week_is_the_longest_running_stores():
    old = _history("2026-01-05", 200)
    young = _history("2026-06-01", 30)
    young["revenue"] = 500.0
    shape = rp.longest_history_shape({"young": young, "old": old})
    assert shape == pytest.approx(WEEK, rel=0.02)
    assert rp.longest_history_shape({"young": young}) == pytest.approx(FLAT)


def test_ranges_hold_about_eight_days_in_ten():
    # A year of nightly forecasts on noisy sales, each judged on its own future.
    history = _history("2025-01-06", 460, noise=0.12)
    actual = history.set_index("date")["revenue"]
    ordinary = set(rp.ordinary_days(actual).index)
    inside = []
    for end in range(90, 440, 5):
        known = history.iloc[:end]
        today = known["date"].iloc[-1].date() + dt.timedelta(days=1)
        for r in _store(known).revenue_rows(today, 14):
            if pd.Timestamp(r.forecast_date) in ordinary:
                inside.append(r.p10 <= actual[pd.Timestamp(r.forecast_date)] <= r.p90)
    assert 0.75 <= np.mean(inside) <= 0.90


def test_ranges_never_narrow_with_distance():
    widths = list(_store(_history("2026-06-22", 56, noise=0.1)).accuracy.widths.values())
    assert widths == sorted(widths)
    assert widths[0] > 0


DAYS = pd.DatetimeIndex(HISTORY["date"])
#: Something that sells daily, so every day counts as reported.
STAPLE = pd.Series(50.0, index=DAYS)


def test_an_item_counts_open_days_it_did_not_sell_as_zero():
    accuracy, rows = _item(_store(HISTORY), pd.Series(10.0, index=DAYS[::2]), staple=STAPLE)
    assert accuracy is not None
    assert np.mean([r.predicted_qty for r in rows]) == pytest.approx(5.0, rel=0.25)
    assert all(0 <= r.p10 <= r.predicted_qty <= r.p90 for r in rows)


def test_a_day_the_menu_did_not_sync_is_not_a_day_without_sales():
    store = _store(HISTORY)
    sold = pd.Series(20.0, index=DAYS)
    whole, partial = (_item(store, s)[1] for s in (sold, sold.iloc[:-1]))
    assert partial[0].predicted_qty == pytest.approx(whole[0].predicted_qty, rel=0.03)


def test_an_item_that_stopped_selling_is_predicted_at_almost_nothing():
    """Gone four days: the plain level would still say 13 of its usual 20."""
    _, rows = _item(_store(HISTORY), pd.Series(20.0, index=DAYS[:-4]), staple=STAPLE)
    assert all(r.predicted_qty < 3 for r in rows)


@pytest.mark.parametrize("usual", [20.0, 60.0, 200.0])
def test_one_sold_out_day_is_not_a_stop(usual):
    q = pd.Series(usual, index=DAYS)
    q.iloc[-1] = 0.0
    assert rp.scale_after_stop(q, FLAT) is q
    q.iloc[-2] = 0.0
    assert rp.scale_after_stop(q, FLAT) is not q


def test_a_stopped_item_is_scored_on_what_it_really_sold():
    """The replay may not know about the drop before it happened."""
    q = pd.Series(20.0, index=DAYS)
    q.iloc[-10:] = 5.0
    accuracy, _ = _item(_store(HISTORY), q, staple=STAPLE)
    steady, _ = _item(_store(HISTORY), pd.Series(5.0, index=DAYS), staple=STAPLE)
    assert accuracy.wape > steady.wape + 0.15


def test_an_ordinary_quiet_day_is_not_a_stop():
    q = pd.Series(20.0, index=DAYS)
    q.iloc[-3:] = 14.0
    assert rp.scale_after_stop(q, FLAT) is q
    # Nor is a rise.
    q.iloc[-6:] = 60.0
    assert rp.scale_after_stop(q, FLAT) is q


def test_an_item_is_forecast_from_its_first_day_and_scored_from_its_fourteenth():
    store = _store(HISTORY)
    new, rows = _item(store, pd.Series(10.0, index=DAYS[-1:]), staple=STAPLE)
    assert new is None and len(rows) == 7
    assert all(r.p10 < r.predicted_qty < r.p90 for r in rows)
    assert _item(store, pd.Series(10.0, index=DAYS[-13:]), staple=STAPLE)[0] is None
    assert _item(store, pd.Series(10.0, index=DAYS[-14:]), staple=STAPLE)[0] is not None
    assert _item(store, pd.Series(dtype=float), staple=STAPLE) == (None, [])


def test_a_renamed_item_carries_on_from_its_old_name():
    old, new = pd.Series(20.0, index=DAYS[:-5]), pd.Series(20.0, index=DAYS[-5:])
    sold = {"Melt (Classic)": old, "Melt (Your Way)": new, "Staple": STAPLE}
    joined, replaced = rp.join_renamed(sold)
    assert list(joined["Melt (Your Way)"].index) == list(DAYS)
    assert replaced == {"Melt (Classic)"}
    out = rp.forecast_items(
        _store(HISTORY), sold, names=list(sold), today=TODAY, horizon_days=7)
    accuracy, rows = out["Melt (Your Way)"]
    assert accuracy is not None
    assert np.mean([r.predicted_qty for r in rows]) == pytest.approx(20.0, rel=0.1)
    # The old name is not predicted a second time beside it.
    assert [r.predicted_qty for r in out["Melt (Classic)"][1]] == [0.0] * 7


@pytest.mark.parametrize("old_name, old, since", [
    ("Fry (Classic)", pd.Series(20.0, index=DAYS[:-5]), 5),  # another item
    ("Melt (Classic)", pd.Series(20.0, index=DAYS), 5),  # still sold beside it
    ("Melt (Classic)", pd.Series(20.0, index=DAYS), 1),  # and on its first day
    ("Melt (20 oz cup)", pd.Series(20.0, index=DAYS[:-5]), 5),  # another size
    ("Melt (20OZ)", pd.Series(20.0, index=DAYS[:-5]), 5),
])
def test_a_new_item_does_not_take_another_ones_history(old_name, old, since):
    new = pd.Series(20.0, index=DAYS[-since:])
    joined, replaced = rp.join_renamed(
        {old_name: old, "Melt (Your Way)": new, "Staple": STAPLE})
    assert len(joined["Melt (Your Way)"]) == since
    assert not replaced


def test_an_item_split_in_two_is_not_counted_twice():
    new = pd.Series(10.0, index=DAYS[-5:])
    joined, replaced = rp.join_renamed({
        "Melt": pd.Series(20.0, index=DAYS[:-5]), "Melt (A)": new, "Melt (B)": new,
        "Staple": STAPLE,
    })
    assert len(joined["Melt (A)"]) == len(joined["Melt (B)"]) == 5
    assert not replaced


def test_yesterdays_surprise_fades_by_half_each_day():
    history = _history("2026-07-06", 42)
    history.loc[41, "revenue"] *= 1.2
    store = _store(history)
    assert 0.1 < store.miss < 0.2
    for r in store.revenue_rows(TODAY, 14):
        plain = store.pattern.on(r.forecast_date)
        assert r.predicted_revenue / plain - 1 == pytest.approx(store.miss * 0.5**r.horizon)
        assert (r.attribution["base"] + sum(g["value"] for g in r.attribution["groups"])
                == pytest.approx(r.predicted_revenue, abs=0.02))
    # Hours and items move with it.
    _, hours = rp.forecast_hours(store, _hourly(HISTORY), today=TODAY, horizon_days=14)
    calm = rp.forecast_hours(_store(HISTORY), _hourly(HISTORY), today=TODAY, horizon_days=14)[1]
    assert hours[12].predicted_orders / calm[12].predicted_orders == pytest.approx(
        1 + store.miss / 2, rel=0.01)


def test_a_surprise_on_a_holiday_or_an_unseen_day_is_not_carried():
    labor_day = _history("2026-07-28", 42)
    assert labor_day["date"].iloc[-1] == pd.Timestamp("2026-09-07")
    labor_day.loc[41, "revenue"] *= 1.5
    assert _store(labor_day).miss == 0.0
    shut = _history("2026-07-06", 42)
    shut.loc[41, "revenue"] = 0.0
    assert _store(shut).miss == 0.0


def test_the_two_days_after_christmas_are_learned_together_with_thanksgivings():
    history = _history("2025-10-01", 100)
    after = history["date"].isin(pd.to_datetime(["2025-11-28", "2025-12-26"]))
    history.loc[after, "revenue"] *= 0.7
    effects = rp.holiday_effects({"a": history}, WEEK)
    assert effects == {"1_after_holiday": pytest.approx(1 - 0.3 * 2 / 3, abs=0.02)}
    rows = _store(
        _history("2026-11-13", 42), effects=effects
    ).revenue_rows(dt.date(2026, 12, 25), 3)
    assert rows[1].predicted_revenue < 0.85 * 1000 * WEEK[5]
    assert rows[2].predicted_revenue == pytest.approx(1000 * WEEK[6], rel=0.01)


def _hourly(history: pd.DataFrame, orders: float = 100.0) -> pd.DataFrame:
    """Lunch and dinner, dinner twice as big, 30 orders in an evening hour."""
    share = np.zeros(24)
    share[12], share[18], share[19] = 0.25, 0.45, 0.30
    return pd.DataFrame([
        {"date": day, "hour": h, "orders": orders * WEEK[day.weekday()] * share[h]}
        for day in history["date"] for h in range(24)
    ])


def test_hours_follow_the_day_and_its_shape():
    store = _store(HISTORY)
    accuracy, rows = rp.forecast_hours(store, _hourly(HISTORY), today=TODAY, horizon_days=14)
    assert len(rows) == 14 * 24
    assert accuracy.wape == pytest.approx(0.0, abs=0.01)
    by_key = {(r.forecast_date, r.hour_bucket): r for r in rows}
    saturday = dt.date(2026, 8, 22)
    assert by_key[(saturday, 18)].predicted_orders == pytest.approx(100 * 1.3 * 0.45, rel=0.02)
    assert by_key[(saturday, 4)].predicted_orders == 0
    assert all(0 <= r.p10 <= r.predicted_orders <= r.p90 for r in rows)


def test_the_replay_carries_the_miss_forward_as_the_forecast_does():
    """Sales that drift slowly: carrying the last miss has to score closer."""
    history = _history("2026-06-01", 84)
    drift = np.repeat(np.array([1.0, 1.25, 0.8, 1.2, 0.85, 1.25, 0.8]), 12)
    history["revenue"] *= drift
    with_carry = _store(history).accuracy.wape

    def flat(known):
        days = pd.date_range(known["date"].iloc[-1] + pd.Timedelta(days=1), periods=7)
        return {d.date(): 1000 * WEEK[d.weekday()] for d in days}

    cutoffs = list(history["date"].iloc[60:77])
    ours = rp.challenger_wapes(history, prior=WEEK, predict=flat, cutoffs=cutoffs)[0]
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(rp, "CARRY", 0.0)
        assert with_carry < _store(history).accuracy.wape - 0.005
        assert ours < rp.challenger_wapes(
            history, prior=WEEK, predict=flat, cutoffs=cutoffs)[0] - 0.005


def test_a_night_hour_belongs_to_its_own_weekday():
    """Open past midnight on Saturday only: no orders at 1 AM on a Tuesday."""
    hourly = _hourly(HISTORY)
    late = (hourly["hour"] == 1) & (hourly["date"].dt.weekday == 5)
    hourly.loc[late, "orders"] = 20.0
    _, rows = rp.forecast_hours(_store(HISTORY), hourly, today=TODAY, horizon_days=7)
    at_one = {r.forecast_date.weekday(): r.predicted_orders for r in rows if r.hour_bucket == 1}
    assert at_one.pop(5) == pytest.approx(20.0, rel=0.1)
    assert set(at_one.values()) == {0.0}


def test_hours_without_enough_days_wait():
    store = _store(HISTORY)
    assert rp.forecast_hours(
        store, _hourly(HISTORY.tail(9)), today=TODAY, horizon_days=14
    ) == (None, [])


def test_the_contest_scores_both_on_the_same_unseen_days():
    history = _history("2026-06-01", 84)
    seen = []

    def predict(known):
        last = known["date"].max()
        seen.append(last)
        return {(last + pd.Timedelta(days=i)).date(): 1000.0 for i in range(1, 15)}

    cutoffs = [pd.Timestamp("2026-07-19"), pd.Timestamp("2026-07-26")]
    ours, theirs = rp.challenger_wapes(history, prior=WEEK, predict=predict, cutoffs=cutoffs)
    assert seen == cutoffs  # the challenger never sees past the cutoff
    assert ours == pytest.approx(0.0, abs=0.01)
    assert theirs > 0.1
    assert rp.challenger_wapes(
        history, prior=WEEK, predict=lambda known: None, cutoffs=cutoffs
    ) is None


NIGHT_SHARE = np.array([0.1, 0.1, *[0.0] * 10, *[0.8 / 12] * 12])


def _night_hours(history):
    """A shop open noon to 2 AM: a fifth of a date's orders are before 2 AM."""
    return pd.DataFrame([
        {"date": d, "hour": h, "orders": 100 * WEEK[d.weekday()] * NIGHT_SHARE[h]}
        for d in history["date"] for h in range(24)
    ])


def _shares(store, history=HISTORY, today=TODAY):
    """Each day's sales, and its orders by hour, over a full day's."""
    sales = {
        r.forecast_date: r.predicted_revenue / (1000 * WEEK[r.forecast_date.weekday()])
        for r in store.revenue_rows(today, 14)
    }
    _, rows = rp.forecast_hours(store, _night_hours(history), today=today, horizon_days=14)
    hours = {}
    for r in rows:
        full = 100 * WEEK[r.forecast_date.weekday()]
        hours.setdefault(r.forecast_date, np.zeros(24))[r.hour_bucket] = r.predicted_orders / full
    return sales, hours


def test_an_early_close_keeps_the_hours_before_it_and_empties_the_night_after():
    short, after = dt.date(2026, 8, 20), dt.date(2026, 8, 21)
    store = _store(HISTORY, early={short: 18 * 60 + 30}, hourly=lambda: _night_hours(HISTORY))
    sales, hours = _shares(store)
    # The night before, and 12:00 to 6:30 PM of the twelve hours after noon.
    assert sales[short] == pytest.approx(0.2 + 0.8 * 6.5 / 12, rel=0.03)
    assert hours[short].sum() == pytest.approx(sales[short], rel=0.03)
    assert hours[short][18] == pytest.approx(NIGHT_SHARE[18] / 2, rel=0.03)
    assert hours[short][19:].sum() == 0
    assert sales[after] == pytest.approx(0.8, rel=0.03)
    assert hours[after][:5].sum() == 0
    assert hours[after][12:] == pytest.approx(NIGHT_SHARE[12:], rel=0.03)
    assert sales[dt.date(2026, 8, 22)] == pytest.approx(1.0, rel=0.03)
    row = next(r for r in store.revenue_rows(TODAY, 14) if r.forecast_date == short)
    assert row.attribution["groups"][-1]["label"] == "Fewer open hours"
    assert row.p10 < row.predicted_revenue < row.p90

    sold = pd.Series(20.0, index=pd.DatetimeIndex(HISTORY["date"]))
    _, items = _item(store, sold)
    _, plain = _item(_store(HISTORY), sold)
    kept = {a.forecast_date: a.predicted_qty / b.predicted_qty for a, b in zip(items, plain)}
    assert kept[short] == pytest.approx(sales[short], rel=0.03)


def test_the_day_after_a_closed_day_has_no_trade_past_midnight():
    closed = LAST + dt.timedelta(days=1)
    today = closed + dt.timedelta(days=1)
    sales, hours = _shares(
        _store(HISTORY, closed={closed}, hourly=lambda: _night_hours(HISTORY)), today=today
    )
    assert sales[today] == pytest.approx(0.8, rel=0.03)
    assert hours[today][:5].sum() == 0


def test_a_mark_on_a_day_that_sold_is_not_a_closure():
    sales, _ = _shares(_store(HISTORY, closed={LAST}, hourly=lambda: _night_hours(HISTORY)))
    assert sales[TODAY] == pytest.approx(1.0, rel=0.03)


def test_a_measured_day_after_christmas_already_lacks_its_night():
    history = _history("2026-11-13", 42)
    christmas, after = dt.date(2026, 12, 25), dt.date(2026, 12, 26)
    store = _store(
        history, effects={"1_after_holiday": 0.7}, closed={christmas},
        hourly=lambda: _night_hours(history),
    )
    sales, hours = _shares(store, history, today=christmas)
    assert sales[after] == pytest.approx(0.7, rel=0.02)
    assert hours[after][:5].sum() == 0
    assert hours[after].sum() == pytest.approx(sales[after], rel=0.03)


def test_new_years_day_loses_its_night_whatever_it_did_last_year():
    history = _history("2026-11-19", 42)
    eve, day = dt.date(2026, 12, 31), dt.date(2027, 1, 1)
    store = _store(
        history, effects={"new_years": 0.8}, early={eve: 18 * 60},
        hourly=lambda: _night_hours(history),
    )
    sales, hours = _shares(store, history, today=eve)
    assert sales[day] == pytest.approx(0.8 * 0.8, rel=0.03)
    assert hours[day].sum() == pytest.approx(sales[day], rel=0.03)


def test_a_day_cut_short_says_nothing_about_a_full_one():
    history = HISTORY.copy()
    history.loc[history["date"] == "2026-08-12", "revenue"] *= 0.4
    history.loc[history["date"] == "2026-08-13", "revenue"] *= 0.8
    early = {dt.date(2026, 8, 12): 18 * 60}
    assert _store(history, early=early).pattern.level == pytest.approx(1000.0, rel=0.01)

    holiday = _history("2026-08-03", 42)
    holiday.loc[holiday["date"] == "2026-09-07", "revenue"] *= 0.5
    assert "labor_day" in rp.holiday_effects({"a": holiday}, WEEK)
    assert rp.holiday_effects({"a": holiday}, WEEK, {"a": {dt.date(2026, 9, 7)}}) == {}


def test_hours_are_loaded_only_when_a_mark_is_near():
    def load():
        raise AssertionError("not needed")

    _store(HISTORY, early={dt.date(2026, 8, 5): 18 * 60}, hourly=load)
