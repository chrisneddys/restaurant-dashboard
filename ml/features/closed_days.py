"""Days someone has marked closed, or closing early, on Store checks."""
from __future__ import annotations

import datetime as dt

from ml.db import connect


def load_closed_days(store_id: str, today: dt.date) -> frozenset[dt.date]:
    """Days closed from yesterday on.

    Yesterday, because a closed day also has no trade past midnight. Not
    further back: a past mark is about the crew's checks, not the till.
    Hollywood has one on 2026-10-29, a full day of sales. What a past day took
    is in the sales table.
    """
    sql = '''
        SELECT "businessDate" FROM "CheckClosure"
        WHERE "storeId" = %s AND "businessDate" >= %s
    '''
    with connect() as conn, conn.cursor() as cur:
        cur.execute(sql, (store_id, today - dt.timedelta(days=1)))
        return frozenset(row[0] for row in cur.fetchall())


def load_early_closes(store_id: str) -> dict[dt.date, int]:
    """Every day the store closed or will close early, with the minute of the day it did.

    Past ones too: a short day says nothing about what a full one sells.
    """
    sql = '''
        SELECT "businessDate", "closesAtMin" FROM "EarlyClose" WHERE "storeId" = %s
    '''
    with connect() as conn, conn.cursor() as cur:
        cur.execute(sql, (store_id,))
        return {row[0]: row[1] for row in cur.fetchall()}


def not_a_full_day_sql(store: str, day: str) -> str:
    """SQL that is true when `day` was not a full day of trade at `store`.

    Both arguments are SQL expressions, never values. A day like that says
    nothing about how good a prediction is: what was predicted for it was
    either nothing, or a full day the store never opened for (#550).

    A day marked closing early always counts. A day marked closed counts only
    if it took under half of what the store usually did in the four weeks
    before it: a past mark can be a mistake (Hollywood has one on 2026-10-29,
    a full day of sales), and that day must still be graded.
    """
    return f'''(
        EXISTS (
            SELECT 1 FROM "EarlyClose" ec
            WHERE ec."storeId" = {store} AND ec."businessDate" = {day}::date
        )
        OR EXISTS (
            SELECT 1 FROM "CheckClosure" cc
            WHERE cc."storeId" = {store} AND cc."businessDate" = {day}::date
              AND NOT COALESCE(
                (SELECT MAX(took."actualRevenue") FROM "ForecastDailyRevenue" took
                 WHERE took."storeId" = cc."storeId" AND took."hourBucket" = 0
                   AND took."forecastDate"::date = cc."businessDate")
                >= 0.5 *
                (SELECT AVG(usual."actualRevenue") FROM "ForecastDailyRevenue" usual
                 WHERE usual."storeId" = cc."storeId" AND usual."hourBucket" = 0
                   AND usual."forecastDate"::date >= cc."businessDate" - 28
                   AND usual."forecastDate"::date < cc."businessDate"),
                FALSE)
        )
    )'''
