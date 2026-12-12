// ─── Sync types ───

export type InvoiceSyncPhase =
  | "fetching-emails"
  | "extracting"
  | "matching"
  | "writing"
  | "complete"
  | "error"

export interface InvoiceSyncProgressEvent {
  phase: InvoiceSyncPhase
  status: "fetching" | "processing" | "writing" | "done" | "error"
  totalProgress: number
  detail: string
  counts: { scanned: number; created: number; skipped: number; errors: number }
  error?: string
}

// ─── Gemini extraction shape ───

export interface InvoiceExtractionLineItem {
  lineNumber: number
  sku: string | null
  productName: string
  description: string | null
  category: string | null
  quantity: number
  unit: string | null
  packSize: number | null
  unitSize: number | null
  unitSizeUom: string | null
  unitPrice: number
  extendedPrice: number
}

export interface InvoiceExtraction {
  vendorName: string
  invoiceNumber: string
  invoiceDate: string | null
  dueDate: string | null
  deliveryAddress: string | null
  lineItems: InvoiceExtractionLineItem[]
  subtotal: number | null
  taxAmount: number | null
  totalAmount: number
  /** True for returns / credit memos. Monetary fields are signed accordingly. */
  isReturn: boolean
}

// ─── Dashboard types ───

export interface InvoiceKpis {
  totalSpend: number
  invoiceCount: number
  avgInvoiceTotal: number
  pendingReviewCount: number
  /** Dollar value of the invoices held in review. Not missing from COGS (COGS is recipe cost × sales); their prices are kept out of recipe costs. */
  pendingReviewTotal: number
  vendorCount: number
  spendByVendor: Array<{ vendor: string; total: number }>
  spendByCategory: Array<{ category: string; total: number }>
}

export interface IngredientPricePoint {
  /** ISO date (YYYY-MM-DD) of the invoice. */
  date: string
  /** $/recipe unit after pack-size + unit conversion. Null when the line cannot be normalized. */
  normalizedUnitPrice: number | null
  /** Recipe unit used for the normalized price. */
  normalizedUnit: string | null
  /** $/unit as captured on the invoice line. */
  rawUnitPrice: number
  /** Unit string on the invoice line (e.g. "CASE", "LB"). */
  rawUnit: string | null
  /** Quantity on the line. */
  quantity: number
  vendor: string
  sku: string | null
  invoiceId: string
  invoiceNumber: string
}

export interface IngredientPriceHistory {
  /** Oldest → newest. */
  points: IngredientPricePoint[]
}

// ─── Store/Vendor breakdown (dashboard snapshot) ───

