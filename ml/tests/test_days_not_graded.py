"""Days a store was shut or cut short are not graded (#550)."""
from __future__ import annotations

import datetime as dt
from unittest.mock import MagicMock

import pytest

from ml.evaluation import nightly_integration as ni
from ml.features.closed_days import not_a_full_day_sql


@pytest.mark.parametrize(
    "fetch",
    [
        ni._fetch_reconciled_revenue,
        ni._fetch_revenue_by_horizon,
        ni._fetch_reconciled_hourly_orders,
        ni._fetch_reconciled_menu_item,
    ],
)
def test_every_grading_query_leaves_them_out(fetch):
    conn = MagicMock()
    cur = conn.cursor.return_value.__enter__.return_value
    cur.fetchall.return_value = []
    fetch(conn, "s1", dt.date(2026, 12, 27))
    sql = cur.execute.call_args[0][0]
    assert "AND NOT " + not_a_full_day_sql('f."storeId"', 'f."forecastDate"') in sql


def test_the_filter_takes_no_parameters():
    # It is pasted into queries that count their own %s.
    assert "%" not in not_a_full_day_sql("a", "b")
