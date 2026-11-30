/** jsdom ships no types and @types/jsdom is not installed; this is the part the TV player tests use. */
declare module "jsdom" {
  export class JSDOM {
    constructor(html: string, options?: { runScripts?: "dangerously" | "outside-only"; url?: string; beforeParse?: (window: Window) => void })
    readonly window: Window & typeof globalThis
  }
}
