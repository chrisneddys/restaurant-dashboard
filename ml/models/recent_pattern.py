"""The forecast every store is served: its recent level times its weekly pattern.

    predicted = usual day lately  x  this weekday  x  this holiday, if it is one

For orders per hour, that day total is then split by when orders come in on
that weekday.

Why this and not the XGBoost models it replaced (2026-12-24):

- It needs four weeks of sales. The revenue model needed about 120 days,
  because its features reach back 90 before the first row can be trained on.
  Glendale, open eight weeks, had no sales forecast at all, and Van Nuys' first
  one was a single number repeated for fourteen days with no range around it.
- It is closer. Same store, same days (Nov 24 to Dec 23), average miss as a
  share of the actual total:

      sales per day     Hollywood  8.8% -> 7.0%   Van Nuys 13%   Glendale 12%
      orders per hour   Hollywood 37% -> 24%, Van Nuys 39% -> 27%,
                        Glendale 46% -> 36%
      items per day     Hollywood 43% -> 27%

  The hourly and item models were fitted on the oldest 80% of the history and
  never refitted, so they kept predicting last summer: Hollywood's hours ran
  27% high and its items 25% high all month.

`run_nightly` still scores the XGBoost revenue model against this one every
night on the same past days, and serves it at any store where it does better.

Everything here is a pure function of the frames passed in.
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, field
from typing import Collection, Iterable, Mapping, Optional

import numpy as np
import pandas as pd

from ml.features.holidays import classify_holiday
from ml.models.revenue import ForecastRow as RevenueForecastRow

#: A store needs four of each weekday before its week has a shape.
MIN_OPEN_DAYS = 28
#: An item needs two weeks on the menu; its week borrows the store's shape.
MIN_ITEM_DAYS = 14

#: Days that shape the week. Chosen, with the two below, on Hollywood from June
#: to November and Van Nuys from Oct 20 to Nov 14, before looking at the days
#: the figures above are measured on.
WINDOW_DAYS = 42
#: A day's say in the usual level halves every week.
LEVEL_HALF_LIFE_DAYS = 7.0
#: How many weeks of this store's own weekday the borrowed pattern counts for.
WEEKDAY_PRIOR_WEIGHT = 6.0
#: How much the other weekdays count in the shape of a day's hours.
OTHER_WEEKDAY_HOUR_WEIGHT = 0.15

#: p10 to p90 is meant to hold the real figure 8 days in 10.
INTERVAL_COVERAGE = 0.80
#: Past days the ranges and the reported accuracy are measured on.
SCORE_DAYS = 28
#: Days ahead that share one range width: 1-3, 4-7, 8 and over.
HORIZON_BANDS = ((1, 3), (4, 7), (8, 14))
#: A holiday that moved sales less than this is ordinary day-to-day noise.
HOLIDAY_NOISE = 0.10

#: Counts under this are too small to size a range from.
_MIN_COUNT = 0.5


@dataclass(frozen=True)
class HourForecastRow:
    forecast_date: dt.date
    hour_bucket: int
    predicted_orders: float
    p10: float
    p90: float


@dataclass(frozen=True)
class ItemForecastRow:
    forecast_date: dt.date
    predicted_qty: float
    p10: float
    p90: float


@dataclass(frozen=True)
class Pattern:
    level: float
    #: Monday first. 1.0 is an average day.
    weekday: np.ndarray

    def on(self, day: dt.date) -> float:
        return self.level * float(self.weekday[day.weekday()])


@dataclass
class Accuracy:
    """How the same method did on the last `SCORE_DAYS` observed days."""

    #: Average miss as a share of the total, one to seven days ahead.
    wape: float
    mae: float
    #: The same figure for "same as this weekday last week".
    naive_wape: Optional[float]
    #: Range half-width per horizon band. A share of the prediction for sales;
    #: a multiple of its square root for counts.
    widths: dict[tuple[int, int], float] = field(default_factory=dict)

    def width(self, horizon: int) -> float:
        for (lo, hi), w in self.widths.items():
            if lo <= horizon <= hi:
                return w
        return max(self.widths.values(), default=0.0)


def _series(df: pd.DataFrame, value_col: str) -> pd.Series:
    return pd.Series(
        df[value_col].to_numpy(dtype=float), index=pd.DatetimeIndex(df["date"])
    ).sort_index()


def ordinary_days(revenue: pd.Series) -> pd.Series:
    """The days that say what a normal day is: observed, open, not a holiday."""
    ordinary = np.array([classify_holiday(d.date()) is None for d in revenue.index], dtype=bool)
    return revenue[(revenue > 0).to_numpy() & ordinary]


def weekday_shape(ordinary: pd.Series) -> np.ndarray:
    """Average of each weekday over the average day. 1.0 where never seen."""
    mean = float(ordinary.mean())
    if ordinary.empty or mean <= 0:
        return np.ones(7)
    by_day = ordinary.groupby(ordinary.index.weekday).mean() / mean
    return by_day.reindex(range(7)).fillna(1.0).to_numpy(dtype=float)


def fit(
    ordinary: pd.Series, as_of: pd.Timestamp, prior: np.ndarray, min_days: int
) -> Optional[Pattern]:
    """Level and week as known at the end of `as_of`."""
    x = ordinary[
        (ordinary.index <= as_of)
        & (ordinary.index > as_of - pd.Timedelta(days=WINDOW_DAYS))
    ]
    if len(x) < min_days:
        return None
    values = x.to_numpy(dtype=float)
    mean = values.mean()
    if mean <= 0:
        return None
    days = x.index.weekday.to_numpy()
    counts = np.bincount(days, minlength=7)
    sums = np.bincount(days, weights=values, minlength=7)
    shape = (sums + WEEKDAY_PRIOR_WEIGHT * mean * prior) / (
        mean * (counts + WEEKDAY_PRIOR_WEIGHT)
    )
    shape = np.maximum(shape, 1e-6)
    age = (as_of - x.index).days.to_numpy(dtype=float)
    weight = 0.5 ** (age / LEVEL_HALF_LIFE_DAYS)
    level = float(np.sum(values / shape[days] * weight) / weight.sum())
    return Pattern(level=level, weekday=shape)


def longest_history_shape(histories: Mapping[str, pd.DataFrame]) -> np.ndarray:
    """The week of the account's longest-running store, which a new store leans on."""
    ordinary = [
        ordinary_days(_series(h, "revenue")) for h in histories.values() if not h.empty
    ]
    if not ordinary:
        return np.ones(7)
    longest = max(ordinary, key=len)
    if len(longest) < 2 * MIN_OPEN_DAYS:
        return np.ones(7)
    return weekday_shape(longest[longest.index > longest.index[-1] - pd.Timedelta(days=364)])


def holiday_effects(
    histories: Mapping[str, pd.DataFrame], prior: np.ndarray
) -> dict[str, float]:
    """How much each holiday moved sales, from every past one at every store.

    A holiday seen `n` times keeps `n / (n + 1)` of its measured effect, so one
    odd Fourth of July does not decide the next. A day a store took nothing was
    a closure, which says nothing about a day it opens.
    """
    seen: dict[str, list[float]] = {}
    for history in histories.values():
        if history.empty:
            continue
        revenue = _series(history, "revenue")
        ordinary = ordinary_days(revenue)
        for day, actual in revenue.items():
            holiday = classify_holiday(day.date())
            if holiday is None or not actual > 0:
                continue
            pattern = fit(ordinary, day - pd.Timedelta(days=1), prior, MIN_ITEM_DAYS)
            if pattern is not None:
                seen.setdefault(holiday.name, []).append(actual / pattern.on(day.date()))
    out: dict[str, float] = {}
    for name, ratios in seen.items():
        effect = float(np.mean(ratios)) - 1.0
        if abs(effect) >= HOLIDAY_NOISE:
            out[name] = 1.0 + effect * len(ratios) / (len(ratios) + 1)
    return out


def _holiday_factor(day: dt.date, effects: Mapping[str, float]) -> float:
    holiday = classify_holiday(day)
    return effects.get(holiday.name, 1.0) if holiday is not None else 1.0


def _quantile(errors: np.ndarray) -> float:
    """The split-conformal quantile: slightly over 80% on a small sample."""
    n = len(errors)
    if n == 0:
        return 0.0
    rank = min(1.0, np.ceil((n + 1) * INTERVAL_COVERAGE) / n)
    return float(np.quantile(errors, rank, method="higher"))


def _widths(horizons: np.ndarray, errors: np.ndarray) -> dict[tuple[int, int], float]:
    out: dict[tuple[int, int], float] = {}
    widest = 0.0
    for lo, hi in HORIZON_BANDS:
        errs = errors[(horizons >= lo) & (horizons <= hi)]
        # Further out is never surer, and a band with no past days borrows the
        # one before it.
        widest = max(widest, _quantile(errs))
        out[(lo, hi)] = widest
    return out


def _wape(actual: np.ndarray, predicted: np.ndarray) -> float:
    total = float(np.abs(actual).sum())
    return float(np.abs(actual - predicted).sum() / total) if total > 0 else float("inf")


def _score(
    ordinary: pd.Series, prior: np.ndarray, min_days: int, *, counts: bool, max_horizon: int
) -> Optional[Accuracy]:
    """Replay the method on the last `SCORE_DAYS` days, from each day before."""
    if ordinary.empty:
        return None
    last = ordinary.index[-1]
    targets = ordinary[ordinary.index > last - pd.Timedelta(days=SCORE_DAYS)]
    # Half the days a live forecast needs is enough to score one, or a store
    # that has just reached the minimum would have nothing to score.
    enough = max(MIN_ITEM_DAYS // 2, min_days // 2)
    fits: dict[pd.Timestamp, Optional[Pattern]] = {}
    rows: list[tuple[int, float, float]] = []
    for day, actual in targets.items():
        for h in range(1, max_horizon + 1):
            origin = day - pd.Timedelta(days=h)
            if origin not in fits:
                fits[origin] = fit(ordinary, origin, prior, enough)
            pattern = fits[origin]
            if pattern is not None:
                rows.append((h, float(actual), pattern.on(day.date())))
    if not rows:
        return None
    h, actual, predicted = (np.array(c, dtype=float) for c in zip(*rows))
    if counts:
        scale = np.sqrt(np.maximum(predicted, _MIN_COUNT))
    else:
        scale = np.maximum(predicted, 1e-9)
    near = h <= 7
    if not near.any():
        return None
    week_before = ordinary.reindex(targets.index - pd.Timedelta(days=7)).to_numpy()
    both = ~np.isnan(week_before)
    return Accuracy(
        wape=_wape(actual[near], predicted[near]),
        mae=float(np.abs(actual[near] - predicted[near]).mean()),
        naive_wape=_wape(targets.to_numpy()[both], week_before[both]) if both.any() else None,
        widths=_widths(h, np.abs(actual - predicted) / scale),
    )


def target_days(
    last_observed: dt.date, today: dt.date, horizon_days: int
) -> list[tuple[dt.date, int]]:
    """(day, days ahead of the last observed day) for today and what follows.

    Always `horizon_days` long, also when the newest days have not synced yet.
    """
    first = max(today, last_observed + dt.timedelta(days=1))
    days = [first + dt.timedelta(days=i) for i in range(horizon_days)]
    return [(d, (d - last_observed).days) for d in days]


def _attribution(pattern: Pattern, day: dt.date, factor: float, closed: bool) -> dict:
    """The day's parts in dollars, in the shape `ml.models.attribution` writes."""
    base = round(pattern.level, 2)
    weekday = round(pattern.on(day), 2)
    predicted = round(pattern.on(day) * factor, 2)
    groups = [{"label": "Day of week", "value": round(weekday - base, 2)}]
    if factor != 1.0:
        groups.append({"label": "Holiday", "value": round(predicted - weekday, 2)})
    groups.sort(key=lambda g: abs(g["value"]), reverse=True)
    if closed:
        groups.append({"label": "Store closed", "value": -predicted})
    return {"base": base, "groups": groups}


@dataclass
class StorePattern:
    """Everything the three forecasts of one store share."""

    ordinary: pd.Series
    pattern: Pattern
    accuracy: Accuracy
    last_observed: dt.date
    effects: Mapping[str, float]
    closed: Collection[dt.date]

    @property
    def open_days(self) -> int:
        return len(self.ordinary)

    def revenue_rows(self, today: dt.date, horizon_days: int) -> list[RevenueForecastRow]:
        rows = []
        for day, h in target_days(self.last_observed, today, horizon_days):
            factor = _holiday_factor(day, self.effects)
            closed = day in self.closed
            predicted = 0.0 if closed else self.pattern.on(day) * factor
            half = predicted * self.accuracy.width(h)
            rows.append(RevenueForecastRow(
                forecast_date=day,
                horizon=h,
                predicted_revenue=predicted,
                p10=max(0.0, predicted - half),
                p90=predicted + half,
                attribution=_attribution(self.pattern, day, factor, closed),
            ))
        return rows


def fit_store(
    history: pd.DataFrame,
    *,
    prior: np.ndarray,
    effects: Mapping[str, float],
    closed: Collection[dt.date] = (),
) -> Optional[StorePattern]:
    """None until the store has `MIN_OPEN_DAYS` ordinary days lately."""
    if history.empty:
        return None
    revenue = _series(history, "revenue")
    ordinary = ordinary_days(revenue)
    last = revenue.index[-1]
    pattern = fit(ordinary, last, prior, MIN_OPEN_DAYS)
    accuracy = _score(ordinary, prior, MIN_OPEN_DAYS, counts=False, max_horizon=14)
    if pattern is None or accuracy is None:
        return None
    return StorePattern(ordinary, pattern, accuracy, last.date(), effects, closed)


def _count_range(predicted: float, width: float) -> tuple[float, float]:
    if predicted <= 0:
        return 0.0, 0.0
    half = width * float(np.sqrt(max(predicted, _MIN_COUNT)))
    return max(0.0, predicted - half), predicted + half


def forecast_item(
    store: StorePattern,
    sold: pd.Series,
    *,
    reported: Collection[pd.Timestamp],
    today: dt.date,
    horizon_days: int,
) -> tuple[Optional[Accuracy], list[ItemForecastRow]]:
    """One menu item. `sold` is quantity per day, only on days it sold.

    A day the store was open and the item did not sell is a real zero, from the
    item's first day on the menu; a day the store was shut, or one missing from
    `reported` (days with any item sales at all), is not a day.
    """
    last = pd.Timestamp(store.last_observed)
    if not sold.empty:
        sold = sold[(sold.index <= last) & (sold > 0)]
    if sold.empty:
        return None, []
    days = store.ordinary.index[
        (store.ordinary.index >= sold.index.min()) & store.ordinary.index.isin(list(reported))
    ]
    quantity = sold.reindex(days).fillna(0.0)
    pattern = fit(quantity, last, store.pattern.weekday, MIN_ITEM_DAYS)
    accuracy = _score(
        quantity, store.pattern.weekday, MIN_ITEM_DAYS, counts=True, max_horizon=horizon_days
    )
    # No sales at all in the scored weeks leaves nothing to measure a miss by.
    if pattern is None or accuracy is None or not np.isfinite(accuracy.wape):
        return None, []
    rows = []
    for day, h in target_days(store.last_observed, today, horizon_days):
        predicted = (
            0.0 if day in store.closed
            else pattern.on(day) * _holiday_factor(day, store.effects)
        )
        p10, p90 = _count_range(predicted, accuracy.width(h))
        rows.append(ItemForecastRow(day, predicted, p10, p90))
    return accuracy, rows


def _hour_shapes(grid: np.ndarray, weekdays: np.ndarray) -> np.ndarray:
    """Share of the day's orders in each hour, per weekday. Shape (7, 24)."""
    everyday = grid.sum(axis=0) * OTHER_WEEKDAY_HOUR_WEIGHT
    shapes = np.stack([
        grid[weekdays == w].sum(axis=0) * (1 - OTHER_WEEKDAY_HOUR_WEIGHT) + everyday
        for w in range(7)
    ])
    totals = shapes.sum(axis=1, keepdims=True)
    return np.divide(shapes, totals, out=np.zeros_like(shapes), where=totals > 0)


def forecast_hours(
    store: StorePattern, hourly: pd.DataFrame, *, today: dt.date, horizon_days: int
) -> tuple[Optional[Accuracy], list[HourForecastRow]]:
    """Orders per hour. `hourly` has a row per date and hour (0 to 23)."""
    if hourly.empty:
        return None, []
    last = pd.Timestamp(store.last_observed)
    grid = (
        hourly.assign(date=pd.to_datetime(hourly["date"]))
        .pivot_table(index="date", columns="hour", values="orders", aggfunc="sum")
        .reindex(columns=range(24))
        .fillna(0.0)
    )
    grid = grid[grid.index.isin(store.ordinary.index) & (grid.sum(axis=1) > 0)]
    totals = grid.sum(axis=1)

    def at(origin: pd.Timestamp, min_days: int):
        pattern = fit(totals, origin, store.pattern.weekday, min_days)
        if pattern is None:
            return None
        recent = grid[
            (grid.index <= origin) & (grid.index > origin - pd.Timedelta(days=WINDOW_DAYS))
        ]
        return pattern, _hour_shapes(recent.to_numpy(), recent.index.weekday.to_numpy())

    live = at(last, MIN_OPEN_DAYS)
    if live is None:
        return None, []

    fits: dict[pd.Timestamp, object] = {}
    horizons, actuals, predictions = [], [], []
    recent_targets = grid[grid.index > last - pd.Timedelta(days=SCORE_DAYS)]
    for day, actual in recent_targets.iterrows():
        for h in range(1, horizon_days + 1):
            origin = day - pd.Timedelta(days=h)
            if origin not in fits:
                fits[origin] = at(origin, MIN_OPEN_DAYS // 2)
            if fits[origin] is None:
                continue
            pattern, shapes = fits[origin]
            horizons.append(np.full(24, h))
            actuals.append(actual.to_numpy(dtype=float))
            predictions.append(pattern.on(day.date()) * shapes[day.weekday()])
    if not horizons:
        return None, []
    h = np.concatenate(horizons)
    actual = np.concatenate(actuals)
    predicted = np.concatenate(predictions)
    near, open_hour = h <= 7, predicted >= _MIN_COUNT
    if not near.any() or not open_hour.any():
        return None, []
    before = grid.reindex(recent_targets.index - pd.Timedelta(days=7)).to_numpy()
    both = ~np.isnan(before).any(axis=1)
    accuracy = Accuracy(
        wape=_wape(actual[near], predicted[near]),
        mae=float(np.abs(actual[near] - predicted[near]).mean()),
        naive_wape=(
            _wape(recent_targets.to_numpy()[both], before[both]) if both.any() else None
        ),
        widths=_widths(
            h[open_hour],
            np.abs(actual - predicted)[open_hour] / np.sqrt(predicted[open_hour]),
        ),
    )

    pattern, shapes = live
    rows = []
    for day, ahead in target_days(store.last_observed, today, horizon_days):
        total = (
            0.0 if day in store.closed
            else pattern.on(day) * _holiday_factor(day, store.effects)
        )
        for hour in range(24):
            orders = total * float(shapes[day.weekday()][hour])
            p10, p90 = _count_range(orders, accuracy.width(ahead))
            rows.append(HourForecastRow(day, hour, orders, p10, p90))
    return accuracy, rows


def challenger_wapes(
    history: pd.DataFrame,
    *,
    prior: np.ndarray,
    predict,
    cutoffs: Iterable[pd.Timestamp],
    horizon_days: int = 14,
) -> Optional[tuple[float, float]]:
    """(this method's miss, the challenger's miss) on the same past days.

    `predict(history)` returns the challenger's {date: sales} from a history
    cut at the cutoff, or None when it cannot fit one.
    """
    revenue = _series(history, "revenue")
    ordinary = ordinary_days(revenue)
    actuals, ours, theirs = [], [], []
    for cutoff in cutoffs:
        pattern = fit(ordinary, cutoff, prior, MIN_OPEN_DAYS)
        other = predict(history[pd.to_datetime(history["date"]) <= cutoff])
        if pattern is None or other is None:
            continue
        for day, value in other.items():
            stamp = pd.Timestamp(day)
            if stamp in ordinary.index and 0 < (stamp - cutoff).days <= horizon_days:
                actuals.append(float(ordinary[stamp]))
                ours.append(pattern.on(stamp.date()))
                theirs.append(float(value))
    if not actuals:
        return None
    actual = np.array(actuals)
    return _wape(actual, np.array(ours)), _wape(actual, np.array(theirs))
