import QRCode from "qrcode"
import { prisma } from "@/lib/prisma"
import { checkLink } from "@/lib/checks/crew"
import type { SubmissionContent } from "@/lib/checks/data"
import { DEFAULT_TEMPLATES } from "@/lib/checks/defaults"
import { emailConfigured } from "@/lib/checks/email"
import { shortStoreName } from "@/lib/checks/names"
import { checkReportContent } from "@/lib/checks/report"
import { ensureCheckSetup } from "@/lib/checks/setup"
import { addDays, CHECK_KINDS, CHECK_LABEL, laInstant, minutesLabel, todayLA, windowOverrides, windowRange, WINDOW_SELECT } from "@/lib/checks/time"
import { classify, guardSection, type StreamedSections } from "./types"
import type { SectionData } from "@/lib/counter/section-data"

/**
 * Store checks, Links & email: each store's poster and link, who gets the
 * check emails, and how long crew photos stay. Two reads side by side, both
 * filtered by `accountId`.
 */

export type LinksData = {
  stores: LinkStore[]
  /** Where every check is emailed. */
  reportEmails: string[]
  emailReady: boolean
  /** Days crew photos are kept before the nightly cleanup deletes them; null keeps them forever. */
  photoKeepDays: number | null
  /** Today at the stores, for the "photos from before" date. */
  today: string
  /** The real email, drawn from a made-up check. */
  example: { subject: string; html: string }
}
type LinkStore = {
  id: string
  name: string
  link: string
  /** QR modules, row by row, "1" = dark. */
  qr: { size: number; cells: string }
  /** Morning and Night, for the poster: names and submit windows in English and Spanish. */
  windows: Array<{
    label: string
    labelEs: string
    opens: string
    /** The usual submit range, "12:30 am – 2:00 am". */
    submit: string
    /** Days that close later or earlier, "3:00 am Fri, Sat, Sun", and the same in Spanish. */
    until: string[]
    untilEs: string[]
  }>
}
export type LinksSections = { links: SectionData<LinksData> }

export function getChecksLinksSectionPromises(opts: { accountId: string; now: Date }): StreamedSections<LinksSections> {
  return {
    links: guardSection(
      classify(() => loadLinks(opts.accountId, opts.now), {
        retryAction: "checks.links",
        isEmpty: (d) => d.stores.length === 0,
        emptyReason: "no_stores",
      }),
      "checks.links",
    ),
  }
}

const readStores = (accountId: string) =>
  prisma.store.findMany({
    where: { accountId, isActive: true },
    select: { id: true, name: true, checkCode: true, checkTemplates: { select: { kind: true, ...WINDOW_SELECT } } },
    orderBy: { name: "asc" },
  })

async function loadLinks(accountId: string, now: Date): Promise<LinksData> {
  const [first, account] = await Promise.all([
    readStores(accountId),
    prisma.account.findUnique({ where: { id: accountId }, select: { checkReportEmails: true, checkPhotoKeepDays: true } }),
  ])
  // Only a store still missing its code or a checklist is set up, and the
  // stores read again. Once they all are, the usual case, this is one read.
  const unfinished = first.filter((r) => !r.checkCode || r.checkTemplates.length < DEFAULT_TEMPLATES.length)
  await Promise.all(unfinished.map((r) => ensureCheckSetup(r.id)))
  const rows = unfinished.length > 0 ? await readStores(accountId) : first
  const today = todayLA(now)

  return {
    reportEmails: account?.checkReportEmails ?? [],
    photoKeepDays: account?.checkPhotoKeepDays ?? null,
    emailReady: emailConfigured(),
    today,
    example: exampleEmail(rows[0] ? shortStoreName(rows[0].name) : "Store", addDays(today, -1)),
    stores: rows
      .filter((r) => r.checkCode)
      .map((r) => {
        const link = checkLink(r.checkCode!)
        return {
          id: r.id,
          name: r.name,
          link,
          qr: qrCells(link),
          windows: CHECK_KINDS.flatMap((kind) => {
            const t = r.checkTemplates.find((x) => x.kind === kind)
            // Every poster shows Morning and Night, the same on all three
            // stores (owner 2026-11-25), even while one is switched off.
            if (!t) return []
            return [{
              label: CHECK_LABEL[kind].en,
              labelEs: CHECK_LABEL[kind].es,
              opens: minutesLabel(t.opensAtMin),
              submit: windowRange(t),
              until: windowOverrides(t),
              untilEs: windowOverrides(t, "es"),
            }]
          }),
        }
      }),
  }
}

/** Error correction H: the logo covers the middle and the code still reads. */
function qrCells(link: string): LinkStore["qr"] {
  const { size, data } = QRCode.create(link, { errorCorrectionLevel: "H" }).modules
  let cells = ""
  for (let i = 0; i < size * size; i++) cells += data[i] ? "1" : "0"
  return { size, cells }
}

/** What lands in the inbox, made by the same code that writes the real one, from a made-up night. */
function exampleEmail(store: string, day: string): LinksData["example"] {
  const task = (text: string, by: string, min: number, more: { flag?: string; photo?: boolean } = {}) => ({
    text, done: true, by, at: laInstant(day, min).toISOString(), flag: more.flag ?? null, photo: more.photo ?? false,
  })
  const content: SubmissionContent = {
    sections: [
      {
        name: "Kitchen",
        photoRequired: false,
        items: [
          task("Grills scraped and cleaned", "Ana", 17 * 60 + 41, { photo: true }),
          task("Fryer oil filtered", "Jose", 18 * 60 + 20, { flag: "We are low on degreaser" }),
        ],
      },
      { name: "Front", photoRequired: false, items: [task("Restroom cleaned", "Jose", 23 * 60 + 36, { photo: true })] },
    ],
  }
  const { subject, html } = checkReportContent({
    store, kind: "EVENING", day, by: "Ana", submittedAt: laInstant(day, 25 * 60 + 12), lateMinutes: 0, dueAt: null, content, photoCount: 2, link: "#",
  })
  return { subject, html }
}
