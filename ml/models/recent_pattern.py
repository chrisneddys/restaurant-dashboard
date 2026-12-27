"""The forecast every store is served: its recent level times its weekly pattern.

    predicted = usual day lately  x  this weekday  x  what is left of
                yesterday's surprise  x  this holiday, if it is one

The two slow days after Thanksgiving and Christmas count as holidays. Orders
per hour split their day total by when orders come in on that weekday.

Why this and not the XGBoost models it replaced (2026-12-24):

- It needs ten days of sales. The revenue model needed about 120, because its
  features reach back 90 before the first row can be trained on. Glendale,
  open eight weeks, had no sales forecast at all, and Van Nuys' first one was a
  single number repeated for fourteen days with no range around it.
- It is closer. The hourly and item models were fitted on the oldest 80% of the
  history and never refitted, so they kept predicting last summer:
  Hollywood's hours ran 27% high and its items 25% high all month.

Average miss as a share of the actual total, one to seven days ahead, on the
same days: the first version (2026-12-24) and this one (2026-12-25). Settings
were chosen on days to Nov 29. Two choices were settled after seeing December:
how wide the sales ranges are, and keeping slow days in the usual level.

                           to Nov 29           Nov 30 to Dec 23
    sales     Hollywood    8.7% ->  8.3%        6.0% ->  6.1%
              Van Nuys    20.6% -> 19.0%        8.6% ->  8.6%
              Glendale     none -> 12.4%        8.4% ->  8.3%
    hours     Hollywood   24.0% -> 21.9%       23.7% -> 21.4%
              Van Nuys    34.9% -> 33.3%       26.1% -> 25.2%
              Glendale     none -> 38.7%       33.8% -> 32.6%
    items     Hollywood   27.9% -> 24.0%       25.4% -> 24.7%
              Van Nuys    44.0% -> 36.9%       27.4% -> 26.3%
              Glendale     none -> 33.9%       32.8% -> 31.1%

Tried on the same days and left out, because none beat this: weather, paydays,
school breaks, last year's season, Theta and damped smoothing, gradient
boosting and ridge on the leftovers, a pretrained model, sales by channel,
orders times ticket.

`run_nightly` still scores the XGBoost revenue model against this one every
night on the same past days, and serves it at any store where it does better.

Everything here is a pure function of the frames passed in.
"""
from __future__ import annotations

import datetime as dt
import re
from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Callable, Collection, Iterable, Mapping, Optional

import numpy as np
import pandas as pd

from ml.features.holidays import classify_holiday
from ml.models.revenue import ForecastRow as RevenueForecastRow

#: A store is forecast from its tenth ordinary day; its week is borrowed.
MIN_OPEN_DAYS = 10
#: Days a replayed forecast needs behind it to be scored.
MIN_REPLAY_DAYS = 7
#: An item is scored once it has two weeks on the menu.
MIN_ITEM_DAYS = 14

#: Days that shape the week.
WINDOW_DAYS = 42
#: A day's say in the usual level halves every week.
LEVEL_HALF_LIFE_DAYS = 7.0
#: How many weeks of this store's own weekday the borrowed pattern counts for.
WEEKDAY_PRIOR_WEIGHT = 6.0
#: The same for a menu item, whose own week is mostly noise.
ITEM_WEEKDAY_PRIOR_WEIGHT = 20.0
#: How much the other weekdays count in the shape of a day's hours.
OTHER_WEEKDAY_HOUR_WEIGHT = 0.15
#: Before this hour a weekday speaks only for itself: some nights the shop
#: trades past midnight and some it does not.
FIRST_SHARED_HOUR = 10
#: Orders before this hour belong to the night before.
DAY_STARTS_HOUR = 5
#: Days that shape the split over hours. It moves slower than the level.
HOUR_WINDOW_DAYS = 84

#: If yesterday ran over or under its usual, tomorrow keeps half of that, the
#: day after a quarter, and so on.
CARRY = 0.5
#: Yesterday's miss counts up to this much.
MAX_CARRY = 0.30

#: p10 to p90 is meant to hold the real figure 8 days in 10.
INTERVAL_COVERAGE = 0.80
#: Past days the ranges and the reported accuracy are measured on.
SCORE_DAYS = 28
#: Sales ranges look back twice as far: four weeks can all be calm ones.
SALES_RANGE_DAYS = 56
#: Days ahead that share one range width: 1-3, 4-7, 8 and over.
HORIZON_BANDS = ((1, 3), (4, 7), (8, 14))
#: A holiday that moved sales less than this is ordinary day-to-day noise.
HOLIDAY_NOISE = 0.10
#: Days a store needs before a holiday for that holiday to be measured.
MIN_EFFECT_DAYS = 14
#: Holidays followed by slow days, and how many.
QUIET_AFTER = ("thanksgiving", "christmas")
QUIET_DAYS = 2
AFTER_HOLIDAY = "_after_holiday"

#: A menu item has stopped, or nearly, when its rate at least halves with this
#: much evidence (log likelihood ratio over the usual spread of its counts).
STOP_RATIO = 0.5
STOP_EVIDENCE = 8.0
#: ...over at least this many days, so that one sold-out or half-synced day is
#: never taken for the end of an item.
STOP_DAYS = 2
#: Variance of an item's daily count over its mean, and how that grows with it.
ITEM_SPREAD = 1.6
ITEM_SPREAD_GROWTH = 0.06

#: Range of a count, in square roots of it, before any item has its own.
NEW_ITEM_WIDTH = 2.0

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
    """The days that say what a normal day is: observed, open, not a holiday.

    The slow days after a holiday stay in, though they are also learned as an
    effect. Leaving them out made no difference to Nov 29 and was worse in
    December (sales 7.5% -> 8.0%): trade stayed slower for a while after them.
    """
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
    ordinary: pd.Series,
    as_of: pd.Timestamp,
    prior: np.ndarray,
    min_days: int,
    prior_weight: float = WEEKDAY_PRIOR_WEIGHT,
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
    shape = (sums + prior_weight * mean * prior) / (mean * (counts + prior_weight))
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
    if len(longest) < 56:
        return np.ones(7)
    return weekday_shape(longest[longest.index > longest.index[-1] - pd.Timedelta(days=364)])


def special_day(day: dt.date) -> Optional[tuple[str, int]]:
    """(name, days since the last ordinary night) for a holiday or a slow day after one."""
    holiday = classify_holiday(day)
    if holiday is not None:
        return holiday.name, 1
    for after in range(1, QUIET_DAYS + 1):
        before = classify_holiday(day - dt.timedelta(days=after))
        if before is not None and before.name in QUIET_AFTER:
            return f"{after}{AFTER_HOLIDAY}", after + 1
    return None


def holiday_effects(
    histories: Mapping[str, pd.DataFrame],
    prior: np.ndarray,
    early: Mapping[str, Collection[dt.date]] = MappingProxyType({}),
) -> dict[str, float]:
    """How much each holiday moved sales, from every past one at every store.

    The two days after Thanksgiving and Christmas are learned the same way,
    both holidays together.

    A holiday seen `n` times keeps `n / (n + 1)` of its measured effect, so one
    odd Fourth of July does not decide the next. A day a store took nothing was
    a closure, which says nothing about a day it opens. A day in `early` was cut
    short, which is counted on its own (`StorePattern.open_share`).
    """
    seen: dict[str, list[float]] = {}
    for store, history in histories.items():
        if history.empty:
            continue
        revenue = _series(history, "revenue")
        ordinary = ordinary_days(revenue)
        for day, actual in revenue.items():
            special = special_day(day.date())
            if special is None or not actual > 0 or day.date() in early.get(store, ()):
                continue
            name, since = special
            pattern = fit(ordinary, day - pd.Timedelta(days=since), prior, MIN_EFFECT_DAYS)
            if pattern is not None:
                seen.setdefault(name, []).append(actual / pattern.on(day.date()))
    out: dict[str, float] = {}
    for name, ratios in seen.items():
        effect = float(np.mean(ratios)) - 1.0
        if abs(effect) >= HOLIDAY_NOISE:
            out[name] = 1.0 + effect * len(ratios) / (len(ratios) + 1)
    return out


def _holiday_factor(day: dt.date, effects: Mapping[str, float]) -> float:
    special = special_day(day)
    return effects.get(special[0], 1.0) if special is not None else 1.0


def last_miss(ordinary: pd.Series, pattern: Pattern, as_of: pd.Timestamp) -> float:
    """How far `as_of` ran from its usual, as a share. 0 on a day that was not usual."""
    if as_of not in ordinary.index or special_day(as_of.date()) is not None:
        return 0.0
    miss = float(ordinary[as_of]) / pattern.on(as_of.date()) - 1.0
    return float(np.clip(miss, -MAX_CARRY, MAX_CARRY))


def _carry(miss: float, horizon: int) -> float:
    return 1.0 + miss * CARRY**horizon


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
    ordinary: pd.Series,
    prior: np.ndarray,
    *,
    counts: bool,
    max_horizon: int,
    prior_weight: float = WEEKDAY_PRIOR_WEIGHT,
    range_days: int = SCORE_DAYS,
    prepare: Optional[Callable[[pd.Series, np.ndarray], pd.Series]] = None,
) -> Optional[Accuracy]:
    """Replay the method on the latest days, each from the days before it.

    Accuracy is read off the last `SCORE_DAYS`, ranges off the last `range_days`.
    Sales carry the last miss forward here as they do live; counts are scored
    on their own pattern. `prepare` sees only the days before each replayed
    night, as it would have then.
    """
    if ordinary.empty:
        return None
    last = ordinary.index[-1]
    targets = ordinary[ordinary.index > last - pd.Timedelta(days=max(range_days, SCORE_DAYS))]
    fits: dict[pd.Timestamp, Optional[tuple[Pattern, float]]] = {}
    rows: list[tuple[int, float, float, bool]] = []
    for day, actual in targets.items():
        for h in range(1, max_horizon + 1):
            origin = day - pd.Timedelta(days=h)
            if origin not in fits:
                known = ordinary[ordinary.index <= origin]
                if prepare is not None:
                    known = prepare(known, prior)
                pattern = fit(known, origin, prior, MIN_REPLAY_DAYS, prior_weight)
                fits[origin] = pattern and (
                    pattern, 0.0 if counts else last_miss(ordinary, pattern, origin)
                )
            if fits[origin] is not None:
                pattern, miss = fits[origin]
                rows.append((
                    h, float(actual), pattern.on(day.date()) * _carry(miss, h),
                    day > last - pd.Timedelta(days=SCORE_DAYS),
                ))
    if not rows:
        return None
    h, actual, predicted, recent = (np.array(c, dtype=float) for c in zip(*rows))
    if counts:
        scale = np.sqrt(np.maximum(predicted, _MIN_COUNT))
    else:
        scale = np.maximum(predicted, 1e-9)
    near = (h <= 7) & (recent > 0)
    if not near.any():
        return None
    scored = targets[targets.index > last - pd.Timedelta(days=SCORE_DAYS)]
    week_before = ordinary.reindex(scored.index - pd.Timedelta(days=7)).to_numpy()
    both = ~np.isnan(week_before)
    return Accuracy(
        wape=_wape(actual[near], predicted[near]),
        mae=float(np.abs(actual[near] - predicted[near]).mean()),
        naive_wape=_wape(scored.to_numpy()[both], week_before[both]) if both.any() else None,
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


def _attribution(
    pattern: Pattern, day: dt.date, carry: float, factor: float, share: float
) -> dict:
    """The day's parts in dollars, in the shape `ml.models.attribution` writes."""
    base = round(pattern.level, 2)
    weekday = round(pattern.on(day), 2)
    carried = round(pattern.on(day) * carry, 2)
    predicted = round(pattern.on(day) * carry * factor, 2)
    groups = [{"label": "Day of week", "value": round(weekday - base, 2)}]
    if carried != weekday:
        groups.append({"label": "Yesterday", "value": round(carried - weekday, 2)})
    if factor != 1.0:
        groups.append({"label": "Holiday", "value": round(predicted - carried, 2)})
    groups.sort(key=lambda g: abs(g["value"]), reverse=True)
    if share != 1.0:
        groups.append({
            "label": "Store closed" if share == 0 else "Fewer open hours",
            "value": round(predicted * share, 2) - predicted,
        })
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
    miss: float = 0.0
    #: Days that close early, and the minute of the day they do.
    early: Mapping[dt.date, int] = field(default_factory=dict)
    #: Share of a full day's orders per weekday and hour. Only needed next to
    #: a day marked closed or closing early.
    hours: Optional[np.ndarray] = None

    def open_hours(self, day: dt.date) -> tuple[np.ndarray, np.ndarray]:
        """How much of each hour the store trades: after the night before, and in all.

        A day closed or cut short takes the hours past midnight with it, and
        those are on the next day's date.
        """
        night, full = np.ones(24), np.ones(24)
        before = day - dt.timedelta(days=1)
        if before in self.closed or before in self.early:
            until = self.early.get(before, 0) / 60 - 24
            hours = np.arange(DAY_STARTS_HOUR)
            night[:DAY_STARTS_HOUR] = np.clip(until - hours, 0.0, 1.0)
        full *= night
        if day in self.early:
            hours = np.arange(DAY_STARTS_HOUR, 24)
            full[DAY_STARTS_HOUR:] = np.clip(self.early[day] / 60 - hours, 0.0, 1.0)
        return night, full

    def open_share(self, day: dt.date) -> float:
        """The share of its usual sales a day keeps with the hours it is open.

        On Christmas Eve 2026 two stores closed at 6 PM. A normal Thursday cut
        there by its usual hours is 2% under and 5% over what they took.
        """
        if day in self.closed:
            return 0.0
        if self.hours is None:
            return 1.0
        night, full = self.open_hours(day)
        usual = self.hours[day.weekday()]
        special = special_day(day)
        # The slow days after Christmas and Thanksgiving were measured on days
        # that had no trade past midnight either: it is already in there.
        slow = special is not None and special[0].endswith(AFTER_HOLIDAY)
        measured = night if slow and special[0] in self.effects else 1.0
        whole = float((usual * measured).sum())
        return float((usual * full).sum()) / whole if whole > 0 else 1.0

    def factor(self, day: dt.date, horizon: int) -> float:
        """What the day does to everything the store sells."""
        return (
            _carry(self.miss, horizon) * _holiday_factor(day, self.effects) * self.open_share(day)
        )

    @property
    def open_days(self) -> int:
        return len(self.ordinary)

    def revenue_rows(self, today: dt.date, horizon_days: int) -> list[RevenueForecastRow]:
        rows = []
        for day, h in target_days(self.last_observed, today, horizon_days):
            predicted = self.pattern.on(day) * self.factor(day, h)
            half = predicted * self.accuracy.width(h)
            rows.append(RevenueForecastRow(
                forecast_date=day,
                horizon=h,
                predicted_revenue=predicted,
                p10=max(0.0, predicted - half),
                p90=predicted + half,
                attribution=_attribution(
                    self.pattern, day, _carry(self.miss, h),
                    _holiday_factor(day, self.effects), self.open_share(day),
                ),
            ))
        return rows


def fit_store(
    history: pd.DataFrame,
    *,
    prior: np.ndarray,
    effects: Mapping[str, float],
    closed: Collection[dt.date] = (),
    early: Mapping[dt.date, int] = MappingProxyType({}),
    hourly: Optional[Callable[[], pd.DataFrame]] = None,
) -> Optional[StorePattern]:
    """None until the store has `MIN_OPEN_DAYS` ordinary days lately.

    `hourly` loads orders per hour, and is called only when a day marked closed
    or closing early is close enough to matter.
    """
    if history.empty:
        return None
    revenue = _series(history, "revenue")
    ordinary = ordinary_days(revenue)
    # Nor does a day cut short, or the one after it, which lost its night.
    short = pd.DatetimeIndex(list(early))
    ordinary = ordinary[
        ~ordinary.index.isin(short) & ~ordinary.index.isin(short + pd.Timedelta(days=1))
    ]
    # A day marked closed that sold was open.
    sold = {d.date() for d in revenue.index[revenue > 0]}
    closed = frozenset(d for d in closed if d not in sold)
    last = revenue.index[-1]
    pattern = fit(ordinary, last, prior, MIN_OPEN_DAYS)
    accuracy = _score(
        ordinary, prior, counts=False, max_horizon=14, range_days=SALES_RANGE_DAYS
    )
    if pattern is None or accuracy is None:
        return None
    shapes = None
    if hourly is not None and any(d >= last.date() for d in (*closed, *early)):
        recent = _hour_grid(hourly(), ordinary.index)
        recent = recent[recent.index > last - pd.Timedelta(days=HOUR_WINDOW_DAYS)]
        if not recent.empty:
            shapes = _hour_shapes(recent.to_numpy(), recent.index.weekday.to_numpy())
    return StorePattern(
        ordinary, pattern, accuracy, last.date(), effects, closed,
        miss=last_miss(ordinary, pattern, last), early=dict(early), hours=shapes,
    )


def _count_range(predicted: float, width: float) -> tuple[float, float]:
    if predicted <= 0:
        return 0.0, 0.0
    half = width * float(np.sqrt(max(predicted, _MIN_COUNT)))
    return max(0.0, predicted - half), predicted + half


def _stem(name: str) -> str:
    """The name without its bracketed notes. "(20 oz cup)" is another product."""
    return re.sub(r"\s*\((?!\d+\s*oz).*?\)", "", name, flags=re.I).strip().lower()


def join_renamed(
    sold: Mapping[str, pd.Series]
) -> tuple[dict[str, pd.Series], frozenset[str]]:
    """Give an item that replaced one of the same name that one's history.

    The words outside the brackets match, and the old name all but stopped when
    the new one started. A best seller was renamed like this in November 2026:
    read as two items, the old name kept being predicted for weeks and the new
    one had no forecast.

    Returns every item's sales, and the names that were replaced. One old name
    that two new ones could have replaced goes to neither.
    """
    sold = {name: s[s > 0].sort_index() for name, s in sold.items()}
    sold = {name: s for name, s in sold.items() if not s.empty}
    if not sold:
        return {}, frozenset()
    newest = max(s.index[-1] for s in sold.values())
    oldest = min(s.index[0] for s in sold.values())
    heirs: dict[str, list[str]] = {}
    for name, own in sold.items():
        first = own.index[0]
        if first == oldest or first <= newest - pd.Timedelta(days=WINDOW_DAYS):
            continue
        for other, theirs in sold.items():
            if other == name or not _stem(name) or _stem(other) != _stem(name):
                continue
            days = pd.Timedelta(days=14)
            before = theirs[(theirs.index < first) & (theirs.index >= first - days)].sum() / 14
            left = theirs[theirs.index >= first].sum() / ((newest - first).days + 1)
            if before > 0 and left < 0.2 * before:
                heirs.setdefault(other, []).append(name)
    out, replaced = dict(sold), set()
    for old, names in heirs.items():
        if len(names) == 1:
            out[names[0]] = out[names[0]].add(sold[old], fill_value=0.0)
            replaced.add(old)
    return out, frozenset(replaced)


def scale_after_stop(quantity: pd.Series, shape: np.ndarray) -> pd.Series:
    """Bring the days before a sudden drop down to the rate after it.

    Taken off the menu, or a promotion that ended: the old rate says nothing
    about tomorrow. The likelihood of one rate against two is compared at every
    day of the last four weeks. Rises are left to the level, which follows.
    """
    recent = quantity.iloc[-WINDOW_DAYS:]
    n = len(recent)
    sold = np.cumsum(recent.to_numpy(dtype=float)[::-1])
    usual = np.cumsum(shape[recent.index.weekday][::-1])
    if n < 8 or sold[-1] <= 0:
        return quantity
    spread = ITEM_SPREAD + ITEM_SPREAD_GROWTH * sold[-1] / n
    best, cut, ratio = STOP_EVIDENCE, 0, 1.0
    for k in range(STOP_DAYS, min(n - 6, 29)):
        now = sold[k - 1] / usual[k - 1]
        before = (sold[-1] - sold[k - 1]) / (usual[-1] - usual[k - 1])
        if before <= 0 or now >= STOP_RATIO * before:
            continue
        both = sold[-1] / usual[-1]
        evidence = (sold[-1] - sold[k - 1]) * np.log(before / both)
        if now > 0:
            evidence += sold[k - 1] * np.log(now / both)
        if evidence / spread > best:
            # The new rate leans on the old by a third of a day.
            best, cut = evidence / spread, k
            ratio = (sold[k - 1] + 0.3 * before) / (usual[k - 1] + 0.3) / before
    if not cut:
        return quantity
    out = quantity.astype(float).copy()
    out.iloc[: len(out) - cut] *= ratio
    return out


def forecast_items(
    store: StorePattern,
    sold: Mapping[str, pd.Series],
    *,
    names: Collection[str],
    today: dt.date,
    horizon_days: int,
) -> dict[str, tuple[Optional[Accuracy], list[ItemForecastRow]]]:
    """The items in `names`, each from its first day on the menu.

    `sold` is the whole menu's quantity per day it sold: `names` alone would
    miss the item one of them replaced.

    A day the store was open and the item did not sell is a real zero, from the
    item's first day on the menu. A day the store was shut, or on which nothing
    sold at all (a menu sync that has not landed), is not a day.

    An item under `MIN_ITEM_DAYS` has no accuracy of its own, and takes the
    usual range of the others.
    """
    last = pd.Timestamp(store.last_observed)
    joined, replaced = join_renamed(
        {name: s[s.index <= last] for name, s in sold.items() if len(s)}
    )
    reported = sorted(set().union(*(s.index for s in joined.values())))
    open_days = store.ordinary.index[store.ordinary.index.isin(reported)]

    fitted: dict[str, tuple[Pattern, Optional[Accuracy]]] = {}
    for name in names:
        if name not in joined:
            continue
        own = joined[name]
        days = open_days[open_days >= own.index[0]]
        if days.empty:
            continue
        quantity = own.reindex(days).fillna(0.0)
        pattern = fit(scale_after_stop(quantity, store.pattern.weekday), last, store.pattern.weekday, 1, ITEM_WEEKDAY_PRIOR_WEIGHT)
        if pattern is None:
            continue
        accuracy = None
        if len(quantity) >= MIN_ITEM_DAYS:
            accuracy = _score(
                quantity, store.pattern.weekday, counts=True, max_horizon=horizon_days,
                prior_weight=ITEM_WEEKDAY_PRIOR_WEIGHT, prepare=scale_after_stop,
            )
            # No sales at all in the scored weeks leaves nothing to judge by.
            if accuracy is not None and not np.isfinite(accuracy.wape):
                accuracy = None
        fitted[name] = pattern, accuracy

    measured = [a.widths for _, a in fitted.values() if a is not None]
    usual = Accuracy(0.0, 0.0, None, {
        band: float(np.median([w[band] for w in measured])) if measured else NEW_ITEM_WIDTH
        for band in HORIZON_BANDS
    })
    out = {}
    for name, (pattern, accuracy) in fitted.items():
        rows = []
        for day, h in target_days(store.last_observed, today, horizon_days):
            # A replaced name still gets rows: zeros, over last night's forecast.
            predicted = 0.0 if name in replaced else pattern.on(day) * store.factor(day, h)
            p10, p90 = _count_range(predicted, (accuracy or usual).width(h))
            rows.append(ItemForecastRow(day, predicted, p10, p90))
        out[name] = accuracy, rows
    return out


def _hour_grid(hourly: pd.DataFrame, ordinary: pd.DatetimeIndex) -> pd.DataFrame:
    """Orders with a row per ordinary day and a column per hour."""
    if hourly.empty:
        return pd.DataFrame(columns=range(24), index=pd.DatetimeIndex([]), dtype=float)
    grid = (
        hourly.assign(date=pd.to_datetime(hourly["date"]))
        .pivot_table(index="date", columns="hour", values="orders", aggfunc="sum")
        .reindex(columns=range(24))
        .fillna(0.0)
    )
    return grid[grid.index.isin(ordinary) & (grid.sum(axis=1) > 0)]


def _hour_shapes(grid: np.ndarray, weekdays: np.ndarray) -> np.ndarray:
    """Share of the day's orders in each hour, per weekday. Shape (7, 24)."""
    own = np.stack([grid[weekdays == w].sum(axis=0) for w in range(7)])
    everyday = grid.sum(axis=0)
    days = np.bincount(weekdays, minlength=7)
    mix = OTHER_WEEKDAY_HOUR_WEIGHT
    shapes = own * (1 - mix) + everyday * mix
    # The same number of days' worth as the mixed hours, so the two halves of
    # the day stay in proportion.
    worth = (1 - mix) + mix * len(weekdays) / np.maximum(days, 1)
    night = slice(None, FIRST_SHARED_HOUR)
    shapes[:, night] = own[:, night] * worth[:, None]
    totals = shapes.sum(axis=1, keepdims=True)
    return np.divide(shapes, totals, out=np.zeros_like(shapes), where=totals > 0)


def forecast_hours(
    store: StorePattern, hourly: pd.DataFrame, *, today: dt.date, horizon_days: int
) -> tuple[Optional[Accuracy], list[HourForecastRow]]:
    """Orders per hour. `hourly` has a row per date and hour (0 to 23)."""
    if hourly.empty:
        return None, []
    last = pd.Timestamp(store.last_observed)
    grid = _hour_grid(hourly, store.ordinary.index)
    totals = grid.sum(axis=1)

    def at(origin: pd.Timestamp, min_days: int):
        pattern = fit(totals, origin, store.pattern.weekday, min_days)
        if pattern is None:
            return None
        recent = grid[
            (grid.index <= origin) & (grid.index > origin - pd.Timedelta(days=HOUR_WINDOW_DAYS))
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
                fits[origin] = at(origin, MIN_REPLAY_DAYS)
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
        total = pattern.on(day) * store.factor(day, ahead)
        split = shapes[day.weekday()]
        if store.hours is not None:
            split = split * store.open_hours(day)[1]
            split = split / split.sum() if split.sum() > 0 else split
        for hour in range(24):
            orders = total * float(split[hour])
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
        miss = last_miss(ordinary, pattern, cutoff)
        for day, value in other.items():
            stamp = pd.Timestamp(day)
            ahead = (stamp - cutoff).days
            if stamp in ordinary.index and 0 < ahead <= horizon_days:
                actuals.append(float(ordinary[stamp]))
                ours.append(pattern.on(stamp.date()) * _carry(miss, ahead))
                theirs.append(float(value))
    if not actuals:
        return None
    actual = np.array(actuals)
    return _wape(actual, np.array(ours)), _wape(actual, np.array(theirs))
