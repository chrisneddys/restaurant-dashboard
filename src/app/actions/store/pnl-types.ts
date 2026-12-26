import type { Period, PnLRow } from "@/lib/pnl"
import type { CommissionTotals } from "@/lib/counter/commission-core"

/** The rollup's cascade for one scope over one window. */
export type PnLPeriodLines = {
  /**
   * NET SALES — gross less discounts and refunds; tax is not in it. The
   * statement's Total Sales and the denominator of every ratio here. The
   * field name is historical; every surface labels it "Net sales".
   */
  grossSales: number
  /** Gross sales before discounts and refunds: channel sales plus service charges. */
  salesBeforeDiscounts: number
  /** Signed negative. */
  discounts: number
  /** Signed: negative is money given back. */
  refunds: number
  /** Sales tax collected. Informational; in no total. */
  taxCollected: number
  /** Register memos, in no total: cash taken out of the tills (signed negative), put in, and tips. */
  tillPaidOut?: number
  tillPaidIn?: number
  tips?: number
  /** Card processing fees on register and website sales, a POSITIVE cost. In `bottomLine`, not in `fixedCosts`. */
  cardFees?: number
  /** The commission behind `grossSales − netAfterCommissions`, with its coverage. */
  commission: CommissionTotals
  netAfterCommissions: number
  fixedCosts: number
  bottomLine: number
  marginPct: number
  cogsValue: number
  cogsPct: number
  laborValue: number
  laborPct: number
  rentValue: number
  rentPct: number
  /**
   * Store-days in the window that SOLD and have no labor reading, so their
   * labor counts as nothing and the bottom line reads high
   * (`soldDaysWithoutLabor`). Optional so a cached or hand-built result
   * without it reads as 0.
   */
  laborMissingDays?: number
  /**
   * Store-days that SOLD with no Harri reading whose labor was FILLED from
   * the store's monthly labor budget — an estimate, not a reading.
   */
  laborEstimatedDays?: number
  /** Store-days that SOLD with no `DailyCogsItem` row at all: food counted as $0 on them. */
  cogsMissingDays?: number
  /**
   * Sales on menu items whose food cost is not fully counted: no recipe
   * (UNMAPPED, $0) or a recipe with unpriced ingredients (MISSING_COST,
   * only the priced part). Read as a share of `grossSales`.
   */
  uncostedSales?: number
}

export type AllStoresPnLResult =
  | {
      storeCount: number
      combined: PnLPeriodLines
      perStore: Array<
        PnLPeriodLines & {
          storeId: string
          storeName: string
          channelMix: Array<{ channel: string; amount: number }>
          fixedCostsConfigured: boolean
          rows: PnLRow[]
          /**
           * THIS STORE's periods — the same shape as the account-wide
           * `perPeriod` below, over one store.
           *
           * A caller reading N windows for a SELECTED store must read them
           * here. `perPeriod` answers for the whole account whatever the
           * caller is scoped to, and `loadWeekStatements` read it regardless:
           * a single-store P&L printed a correct cascade above an eight-week
           * table summing every store, with nothing on the page to say the two
           * had different scopes.
           */
          perPeriod: PnLPeriodLines[]
        }
      >
      consolidatedRows: PnLRow[]
      /**
       * `combined`, but one entry PER PERIOD rather than for the whole range —
       * so, EVERY store on the account. For one store's periods read
       * `perStore[].perPeriod`.
       *
       * Built by indexing the very arrays `combined` sums — `computeStorePnL`
       * already produces every figure per period and the rollup reduces them.
       * So this re-derives nothing; it is the same numbers, unsummed.
       *
       * It exists so a caller wanting N statements over contiguous windows can
       * make ONE rollup call instead of N. `/dashboard/pnl` made ten (the
       * range, the comparison, and eight trailing weeks); the eight weeks are
       * now one call with eight explicit periods, read off here.
       */
      perPeriod: PnLPeriodLines[]
      periods: Period[]
    }
  | { error: string }
