import { fetchWithTimeout } from "@/lib/fetch-with-timeout"
import { logger } from "@/lib/logger"

const GRAPH_BASE = "https://graph.microsoft.com/v1.0"

/**
 * GET from Graph, trying once more after a short pause when Microsoft answers
 * 502/503/504. Those are their gateway hiccups (the invoice sync logs an
 * occasional Graph 502 and the next run is fine); one retry keeps a single
 * blip from failing the whole run. Anything else returns as is.
 */
export async function graphGet(url: string, token: string, pauseMs = 2_000): Promise<Response> {
  const init = { headers: { Authorization: `Bearer ${token}` } }
  const res = await fetchWithTimeout(url, init)
  if (res.status !== 502 && res.status !== 503 && res.status !== 504) return res
  await res.body?.cancel()
  await new Promise((r) => setTimeout(r, pauseMs))
  return fetchWithTimeout(url, init)
}

// --- Token cache (same pattern as otter.ts) ---
let cachedToken: string | null = null
let cachedTokenExp = 0 // unix seconds

export async function getGraphAccessToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  if (cachedToken && cachedTokenExp - now > 300) return cachedToken

  const tenantId = process.env.MICROSOFT_TENANT_ID
  const clientId = process.env.MICROSOFT_CLIENT_ID
  const clientSecret = process.env.MICROSOFT_CLIENT_SECRET

  if (!tenantId || !clientId || !clientSecret) {
    throw new Error(
      "Microsoft Graph auth requires MICROSOFT_TENANT_ID, MICROSOFT_CLIENT_ID, and MICROSOFT_CLIENT_SECRET env vars"
    )
  }

  const tokenUrl = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    scope: "https://graph.microsoft.com/.default",
    grant_type: "client_credentials",
  })

  const res = await fetchWithTimeout(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`Microsoft token request failed (${res.status}): ${text}`)
  }

  const data = await res.json()
  cachedToken = data.access_token as string
  cachedTokenExp = now + (data.expires_in as number)
  return cachedToken
}

export function getMailUserId(): string {
  const userId = process.env.MICROSOFT_MAIL_USER_ID
  if (!userId) {
    throw new Error("MICROSOFT_MAIL_USER_ID env var is required (email or user object ID)")
  }
  return userId
}

// --- Types ---

interface GraphMessage {
  id: string
  subject: string | null
  receivedDateTime: string
  from: { emailAddress: { name: string; address: string } } | null
  hasAttachments: boolean
  parentFolderId?: string | null
  /** Set by `fetchInvoiceEmails`: it was in the junk folder. */
  isJunk?: boolean
}

export interface GraphAttachment {
  id: string
  name: string
  contentType: string
  contentBytes: string // base64
  size: number
}

// --- Email fetching ---

/**
 * The id of one of the mailbox's own folders ("junkemail", "deleteditems").
 * Null when it cannot be read: that is logged, and the mail is then read as if
 * it were in the inbox, because stopping every bill would be worse.
 */
async function folderId(name: "junkemail" | "deleteditems", token: string, userId: string): Promise<string | null> {
  try {
    const res = await graphGet(`${GRAPH_BASE}/users/${encodeURIComponent(userId)}/mailFolders/${name}?$select=id`, token)
    if (!res.ok) throw new Error(`Graph mail folder error (${res.status})`)
    const data = (await res.json()) as { id?: unknown }
    if (typeof data.id !== "string") throw new Error("Graph gave no folder id")
    return data.id
  } catch (err) {
    logger.error("[invoice-sync] could not look up a mail folder", err)
    return null
  }
}

/** Emails with an attachment, deleted ones left out and junk ones marked. */
export async function fetchInvoiceEmails(sinceDate: Date): Promise<GraphMessage[]> {
  const token = await getGraphAccessToken()
  const userId = getMailUserId()
  const since = sinceDate.toISOString()

  // Graph rejects $filter combining hasAttachments + $orderby with InefficientFilter.
  // Use a server-side date filter with orderby desc; filter hasAttachments client-side.
  const messages: GraphMessage[] = []
  let url: string | null =
    `${GRAPH_BASE}/users/${encodeURIComponent(userId)}/messages` +
    `?$filter=${encodeURIComponent(`receivedDateTime ge ${since}`)}` +
    `&$orderby=receivedDateTime desc` +
    `&$select=id,subject,receivedDateTime,from,hasAttachments,parentFolderId` +
    `&$top=50`

  while (url) {
    const res: Response = await graphGet(url, token)

    if (!res.ok) {
      const text = await res.text()
      throw new Error(`Graph API error (${res.status}): ${text}`)
    }

    const data = await res.json()
    const batch = (data.value ?? []) as GraphMessage[]
    messages.push(...batch)

    url = data["@odata.nextLink"] ?? null
  }

  const withFiles = messages.filter((m) => m.hasAttachments)
  if (withFiles.length === 0) return []
  const [junk, deleted] = await Promise.all([
    folderId("junkemail", token, userId),
    folderId("deleteditems", token, userId),
  ])
  return withFiles
    .filter((m) => deleted === null || m.parentFolderId !== deleted)
    .map((m) => (junk !== null && m.parentFolderId === junk ? { ...m, isJunk: true } : m))
}

// --- Attachment fetching ---

const MAX_PDF_BYTES = 20 * 1024 * 1024

/**
 * The attachments the invoice sync reads: PDF file attachments under 20MB, in
 * the order Graph lists them. A PDF's position in this list is the
 * `emailAttachmentIndex` its Invoice row is stored under, so the full read
 * and the metadata-only read must filter the same way.
 */
function isInvoicePdf(a: Record<string, unknown>): boolean {
  return (
    a["@odata.type"] === "#microsoft.graph.fileAttachment" &&
    (a.contentType === "application/pdf" ||
      (typeof a.name === "string" && a.name.toLowerCase().endsWith(".pdf"))) &&
    typeof a.size === "number" &&
    a.size < MAX_PDF_BYTES
  )
}

async function listAttachments(messageId: string, select?: string): Promise<Array<Record<string, unknown>>> {
  const token = await getGraphAccessToken()
  const userId = getMailUserId()
  const url =
    `${GRAPH_BASE}/users/${encodeURIComponent(userId)}/messages/${messageId}/attachments` +
    (select ? `?$select=${select}` : "")

  const res = await graphGet(url, token)

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`Graph attachments error (${res.status}): ${text}`)
  }

  const data = await res.json()
  return (data.value ?? []) as Array<Record<string, unknown>>
}

export async function getEmailAttachments(messageId: string): Promise<GraphAttachment[]> {
  // Don't $select contentBytes - only available on fileAttachment subtype, not base attachment
  const attachments = await listAttachments(messageId)
  return attachments.filter(isInvoicePdf).map((a) => ({
    id: a.id as string,
    name: a.name as string,
    contentType: (a.contentType as string) ?? "application/pdf",
    contentBytes: a.contentBytes as string,
    size: a.size as number,
  }))
}

/**
 * How many invoice PDFs an email carries, without downloading them: the
 * base attachment properties only. The sync asks this of emails it has
 * already stored a row for, to find a second bill it has not read yet.
 */
export async function countEmailPdfAttachments(messageId: string): Promise<number> {
  const attachments = await listAttachments(messageId, "id,name,contentType,size")
  return attachments.filter(isInvoicePdf).length
}
