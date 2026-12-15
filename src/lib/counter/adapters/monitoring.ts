
/**
 * Monitoring — `P.monitoring` (`docs/counter/counter-prototype.html`), the
 * shell only. The seven tabs beside it are their own pages, and their own
 * adapters; this one loads nothing on their behalf. They are reached from the
 * `.seg` in the page head (`MONITORING_TABS`), which is why the section that
 * used to list them here — `tabs`, a table of label-and-sentence rows — is
 * gone. See the client's own note.
 *
 * "The one developer-facing surface."
 *
 * Measured before it was written:
 * `docs/counter/measurements/2026-08-28-monitoring.md`. Unlike inventory or
 * stock counts this cluster is well populated — eleven tables, none empty — so
 * the page's problem is not missing data. It is that the data says something
 * the prototype's strip does not.
 *
 * ## `Syncs · Healthy` is false, and two independent signals say so
 *
 * **PredictHQ has failed 21 of 21 runs in seven days**, and the errors are a
 * sequence rather than noise: five `HTTP 402 subscription expired`, then
 * sixteen `HTTP 401 unauthorized`. The subscription lapsed and then the
 * credential stopped working.
 *
 * Separately, every row in `ErrorEvent` is the cron watchdog reporting that
 * `otter.metrics.sync` is overdue and has failed three times consecutively.
 * Two systems that do not know about each other both say the syncs are
 * unhealthy.
 *
 * So the first cell reports the failure rate and names the provider, and a
 * DEAD integration is counted apart from a FLAKY one — open-meteo's three
 * failures are all SSL handshake timeouts, which is a different kind of thing
 * and recovers on its own. One number for both would flatten them.
 *
 * ## The developer-only claim it cannot enforce
 *
 * `P.monitoring`'s sub is "Developer only · not visible to the owner". No
 * helper in this product enforces that: `Role` holds only OWNER and DEVELOPER
 * and every access helper accepts both, so `hasOwnerAccess` is true for
 * everyone who can log in. A strict `role === "DEVELOPER"` check WOULD bite —
 * it is the OWNER it would exclude — which is exactly why it is not applied
 * here. Chris is the OWNER, so that gate would shut him out of his own
 * monitoring, and locking the owner out of a surface is his call, not a
 * cleanup's.
 *
 * The leak underneath it is not a judgment call and has been closed: every
 * tenant-scoped query on these tabs now filters by `accountId` (see
 * `MonitoringInput`). A second account added tomorrow cannot read this one's
 * users, stores, orders, ingredients or forecasts here, gate or no gate.
 */

/**
 * Every monitoring adapter takes this. The tabs read two different kinds of
 * table and the boundary runs between them:
 *
 * - Tenant business data — `User`, `PageView`, `Store`, `OtterOrder`,
 *   `IngredientMatchDecision`, `CanonicalIngredient`, `InvoiceLineItem`,
 *   `MlTrainingRun` (whose `scope` is a store id), `ForecastDailyRevenue`,
 *   `OtterDailySummary`, `ChatTurn` — is filtered by `accountId`, reached
 *   through `store: { accountId }` or a `"Store"` join where the model has no
 *   column of its own. These queries had no `where` at all until 2026-09-19.
 * - Infrastructure — `JobRun`, `ErrorEvent`, `CacheStat`, `DbSnapshot`,
 *   `R2BucketSnapshot`, `AiUsageEvent`, `ExternalSignalSyncRun` — describes
 *   the deployment rather than any one tenant and stays global, deliberately.
 *
 * What this does NOT add is the developer-only gate the page claims; see the
 * note below on why that is a separate decision.
 */
export interface MonitoringInput {
  accountId: string
}

/* -- loading ---------------------------------------------------------- */

/* -- helpers ---------------------------------------------------------- */

/* -- sections --------------------------------------------------------- */

/* -- assembly --------------------------------------------------------- */

