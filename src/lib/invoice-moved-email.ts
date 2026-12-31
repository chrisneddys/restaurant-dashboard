// Moving an email to another folder gives it a new id in the mailbox, so the
// invoice sync took a moved email for a new one and read its bill again
// (#485). An email is the same one when it arrived the same second with the
// same subject and the id its rows carry has left the mailbox.
// Pure: the sync route passes in what it already read.

interface MailboxEmail {
  id: string
  subject: string | null
  receivedDateTime: string
  isJunk?: boolean
}

interface StoredPdfRow {
  emailMessageId: string
  emailAttachmentIndex: number
  emailSubject?: string | null
  emailReceivedAt?: Date | null
  reviewReasons?: unknown
}

const key = (receivedMs: number, subject: string | null | undefined) => `${receivedMs}|${(subject ?? "").trim()}`

const fromJunk = (row: StoredPdfRow) =>
  Array.isArray(row.reviewReasons) &&
  row.reviewReasons.some((r) => (r as { kind?: unknown } | null)?.kind === "junk_mail")

/**
 * Which PDFs of each email already have a row, by position, following an email
 * that was moved to its new id.
 *
 * One vendor can send several bills in the same second under one subject, so a
 * moved email is only recognised when exactly one email and one lost id share
 * them; otherwise it is read again, as before. A bill rescued from the junk
 * folder is read again on purpose: that is how the owner says it is real.
 */
export function storedPdfPositions(
  emails: ReadonlyArray<MailboxEmail>,
  rows: ReadonlyArray<StoredPdfRow>,
): Map<string, Set<number>> {
  const here = new Set(emails.map((e) => e.id))
  const stored = new Map<string, Set<number>>()
  const lost = new Map<string, Map<string, { positions: Set<number>; junk: boolean }>>()
  for (const row of rows) {
    if (here.has(row.emailMessageId)) {
      const set = stored.get(row.emailMessageId) ?? new Set<number>()
      set.add(row.emailAttachmentIndex)
      stored.set(row.emailMessageId, set)
      continue
    }
    if (!row.emailReceivedAt) continue
    const k = key(row.emailReceivedAt.getTime(), row.emailSubject)
    const ids = lost.get(k) ?? new Map<string, { positions: Set<number>; junk: boolean }>()
    const one = ids.get(row.emailMessageId) ?? { positions: new Set<number>(), junk: false }
    one.positions.add(row.emailAttachmentIndex)
    one.junk ||= fromJunk(row)
    ids.set(row.emailMessageId, one)
    lost.set(k, ids)
  }
  if (lost.size === 0) return stored

  const sameMoment = new Map<string, MailboxEmail[]>()
  for (const e of emails) {
    const k = key(Date.parse(e.receivedDateTime), e.subject)
    sameMoment.set(k, [...(sameMoment.get(k) ?? []), e])
  }
  for (const [k, ids] of lost) {
    const candidates = sameMoment.get(k) ?? []
    if (ids.size !== 1 || candidates.length !== 1) continue
    const [email] = candidates
    const [{ positions, junk }] = [...ids.values()]
    if (junk && !email.isJunk) continue
    stored.set(email.id, new Set([...(stored.get(email.id) ?? []), ...positions]))
  }
  return stored
}
