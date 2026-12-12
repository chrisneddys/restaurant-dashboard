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

// ─── Store/Vendor breakdown (dashboard snapshot) ───

