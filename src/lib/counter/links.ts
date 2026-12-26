/**
 * The one address of each record the pages point at: a store's day, a person,
 * a check task, a write-up, an order, an invoice. A page that names one of these
 * links here, so a tap lands on the thing itself and not on the list it is in.
 *
 * Desk paths. A phone page passes them through `useSurfaceHref`, which knows
 * each one's phone twin (`src/lib/phone-routes.ts`). Pure, no imports: the
 * emails and the client both use it.
 */

const q = (params: Record<string, string | null | undefined>): string => {
  const s = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v) s.set(k, v)
  const text = s.toString()
  return text ? `?${text}` : ""
}

/** One store on one business day, `YYYY-MM-DD`. */
export const storeDayHref = (storeId: string, day: string) =>
  `/dashboard/stores/${encodeURIComponent(storeId)}/day${q({ date: day })}`

/** One person: a crew row id, or `harri-<userId>` for someone only Harri knows. */
export const personHref = (id: string) => `/dashboard/labor/people/${encodeURIComponent(id)}`
export const harriPersonHref = (userId: number) => personHref(`harri-${userId}`)

/** One task on a store check. `item` is the task's id, or its words on records that carry no id. `day` keeps that day in view however old it gets. */
export const checkTaskHref = (t: { storeId: string; kind: string; item: string; day?: string }) =>
  `/dashboard/checks/task${q({ store: t.storeId, kind: t.kind, item: t.item, day: t.day })}`

/** One check's list, to change it. */
export const checklistHref = (c: { storeId: string; kind: string }) => `/dashboard/checks/checklists${q({ store: c.storeId, kind: c.kind })}`

/** One check on one day, opened on the History page. */
export const checkDayHref = (c: { storeId: string; day: string; kind?: string }) =>
  `/dashboard/checks/history${q({ store: c.storeId, day: c.day, kind: c.kind })}`

export const WRITE_UPS_HREF = "/dashboard/labor/write-ups"
export const writeUpHref = (id: string) => `${WRITE_UPS_HREF}/${encodeURIComponent(id)}`
export const newWriteUpHref = (p: { person?: string; edit?: string } = {}) => `${WRITE_UPS_HREF}/new${q(p)}`

export const orderHref = (id: string) => `/dashboard/orders/${encodeURIComponent(id)}`
export const invoiceHref = (id: string) => `/dashboard/invoices/${encodeURIComponent(id)}`

/** Something the stores buy (a canonical ingredient). */
export const itemHref = (id: string) => `/dashboard/ingredients/${encodeURIComponent(id)}`
/** A vendor, by the name the Vendors page prints. */
export const vendorHref = (name: string) => `/dashboard/operations/vendors/${encodeURIComponent(name)}`

/** Orders at one store on one day, narrowed to an hour, an item or the discounted ones. */
export const ordersHref = (o: { storeId?: string | null; day: string; hour?: number; discounted?: boolean; item?: string }) =>
  `/dashboard/orders${q({
    range: "custom",
    from: o.day,
    to: o.day,
    store: o.storeId,
    hour: o.hour === undefined ? null : String(o.hour),
    discounted: o.discounted ? "1" : null,
    item: o.item,
  })}`

export const reviewsHref = (p: { storeId?: string | null; review?: string } = {}) =>
  `/dashboard/analytics/reviews${q({ store: p.storeId, review: p.review })}`

/** The slug a menu item's page is at: its name in lower case, words joined with "-". */
export const menuItemSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
/** Something on the menu, by the name the register prints. */
export const menuItemHref = (name: string) => `/dashboard/menu/catalog/${menuItemSlug(name)}`
export const recipeHref = (id: string) => `/dashboard/recipes/${encodeURIComponent(id)}`

/** A page at one store (or all of them) and one span of days, as its own store and date controls would set it. */
export const pageAtHref = (path: string, at: { storeId?: string | null; from?: string | null; to?: string | null } = {}) =>
  `${path}${q({
    store: at.storeId,
    ...(at.from && at.to ? { range: "custom", from: at.from, to: at.to } : {}),
  })}`
