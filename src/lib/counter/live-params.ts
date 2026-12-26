/**
 * The address as it is now, for a page building its next one. A tab, a filter
 * or a search box writes itself into the address without asking the server for
 * a new page, so the params a page was rendered with are out of date by then,
 * and a date picked from them would put the reader back on the first tab.
 */
export function liveParams(rendered: URLSearchParams): URLSearchParams {
  return typeof window === "undefined" ? rendered : new URLSearchParams(window.location.search)
}
