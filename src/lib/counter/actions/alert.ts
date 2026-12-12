"use server"

import {
  clearOpenAlerts,
  closeAlerts as closeAlertsInInbox,
  reopenAlerts,
  type ClearAlertsScope,
} from "@/app/actions/alerts/inbox-actions"

/** Every alert behind one inbox row, in one save. See `closeAlerts` in the inbox actions. */
export async function closeAlertRow(
  alertIds: string[],
  how: "acknowledge" | "dismiss",
  explanation?: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await closeAlertsInInbox({ ids: alertIds, how, explanation })
  if (!result.ok) return { ok: false, error: result.error }
  return { ok: true }
}

/**
 * "Clear all" on Needs you. Acknowledges every open alert in the reader's
 * current view and returns their ids, which is everything `undoClearAlerts`
 * needs to put them back.
 */
export async function clearAlerts(
  scope: ClearAlertsScope,
): Promise<{ ok: true; ids: string[]; at: string } | { ok: false; error: string }> {
  const result = await clearOpenAlerts(scope)
  if (!result.ok) return { ok: false, error: result.error }
  return { ok: true, ids: result.ids, at: result.at }
}

/** Undo for `clearAlerts`. */
export async function undoClearAlerts(
  ids: string[],
  at: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await reopenAlerts({ ids, at })
  if (!result.ok) return { ok: false, error: result.error }
  return { ok: true }
}
