import { GoogleGenAI } from "@google/genai"
import { correctDrinkPacks } from "@/lib/invoice-drink-packs"
import OpenAI from "openai"
import type { InvoiceExtraction } from "@/types/invoice"
import { recordAiUsage } from "@/lib/monitoring/ai-usage"
import {
  dropDuplicatedLines,
  fixCreditLineSigns,
  normalizeCatchWeightMeatLines,
  foldFractionalPackSizes,
  normalizeCountPackLines,
} from "@/lib/invoice-sanity"

export const PRIMARY_MODEL = "gpt-4.1-mini"
export const FALLBACK_MODEL = "gemini-2.5-flash"

interface InvoiceExtractionResult {
  extraction: InvoiceExtraction
  /** ID of the model that actually produced the extraction (primary or fallback). */
  model: string
}

interface KnownSkuPackProfile {
  /** Regex matched against the LLM-returned vendorName (e.g. "Sysco" matches "Sysco Los Angeles, Inc."). */
  vendorMatch: RegExp
  sku: string
  unit: string
  packSize: number
  unitSize: number
  unitSizeUom: string
  /** Short label for logs. */
  label: string
}

/**
 * Known-good pack metadata for SKUs that the LLM repeatedly mis-splits or
 * that arrive with null pack metadata. Applied as a post-extraction override:
 * we match `(vendor regex, sku)` and stamp unit/packSize/unitSize/unitSizeUom
 * so downstream cost derivation (`deriveCostFromLineItem`) lands on the right
 * $/recipeUnit.
 *
 * Vendor matching is a regex against the raw `vendorName` from extraction —
 * vendors print under several variants ("Sysco" vs "Sysco Los Angeles, Inc.")
 * so we anchor on the brand stem.
 *
 * Add SKUs here only after confirming the canonical pack shape with the
 * vendor or by physical inspection of the product.
 */
const KNOWN_SKU_PACK_PROFILES: KnownSkuPackProfile[] = [
  {
    vendorMatch: /\bsysco\b/i,
    sku: "2717106",
    unit: "CS",
    packSize: 1,
    unitSize: 12,
    unitSizeUom: "CT",
    label: "Sysco Boston/Bibb hydroponic lettuce, 12-count case",
  },
  {
    vendorMatch: /\bpremier deli\b/i,
    sku: "813",
    unit: "EA",
    packSize: 1,
    unitSize: 1,
    // "EA", not "PAIL": the pickle price turns one EA into chips, and PAIL is no unit it knows.
    unitSizeUom: "EA",
    label: "Premier Deli sandwich-cut pickle, 5-gal pail",
  },
  {
    vendorMatch: /\bindividual foodservice\b/i,
    sku: "G299",
    unit: "TUB",
    packSize: 1,
    unitSize: 5,
    unitSizeUom: "GAL",
    label: "IFS peppers whole yellow, 5-gal tub",
  },
  {
    vendorMatch: /\bsysco\b/i,
    sku: "3812807",
    unit: "CS",
    packSize: 1,
    unitSize: 40,
    unitSizeUom: "LB",
    label: "Sysco Packer Onion Sweet Fresh, 40-lb bag",
  },
  {
    vendorMatch: /\bsysco\b/i,
    sku: "1763432",
    unit: "CS",
    packSize: 1,
    unitSize: 25,
    unitSizeUom: "LB",
    label: "Sysco Imported Tomato Bulk 5x6, 25-lb box",
  },
  {
    vendorMatch: /\bsysco\b/i,
    sku: "1405521",
    unit: "CS",
    packSize: 4,
    unitSize: 1,
    unitSizeUom: "GAL",
    label: "Sysco Lyon chocolate syrup, 4x1-gal case",
  },
  {
    vendorMatch: /\bsysco\b/i,
    sku: "5296108",
    unit: "CS",
    packSize: 4,
    unitSize: 1,
    unitSizeUom: "GAL",
    label: "Sysco Lyon strawberry syrup, 4x1-gal case",
  },
  // The pack column runs together ("2 1 GAL" reads as 21 gallons), which put a
  // jug at $4.85 instead of $50.88 on 9 of 15 invoices through 2026-11.
  {
    vendorMatch: /\bsysco\b/i,
    sku: "8116788",
    unit: "CS",
    packSize: 2,
    unitSize: 1,
    unitSizeUom: "GAL",
    label: "Sysco Keyston quat sanitizer, 2x1-gal case",
  },
  // The model repeatedly promotes the "20 OZ" cup volume from the product
  // name into the pack fields (9 distinct shapes extracted across 14
  // invoices). Canonical shape confirmed by extraction-history majority and
  // $/cup plausibility ($96.55 / 1000 ≈ 9.7¢ per 20-oz PET cup).
  {
    vendorMatch: /\bsysco\b/i,
    sku: "7370699",
    unit: "CS",
    packSize: 1,
    unitSize: 1000,
    unitSizeUom: "CT",
    label: "Sysco Greeno PET cup 20 oz, 1000-count case",
  },
  {
    vendorMatch: /\bsysco\b/i,
    sku: "7190716",
    unit: "CS",
    packSize: 1,
    unitSize: 1000,
    unitSizeUom: "CT",
    label: "Sysco Greeno flat lid w/hole 20 oz, 1000-count case",
  },
]

/**
 * Mutates the extraction in place to apply known-SKU pack profiles. Returns
 * the same object for convenience. No-op when the vendor is unrecognized or
 * no line items match a known SKU.
 */
function applyKnownSkuPackProfiles(extraction: InvoiceExtraction): InvoiceExtraction {
  const vendor = extraction.vendorName ?? ""
  if (!vendor) return extraction
  let applied = 0
  for (const line of extraction.lineItems) {
    if (!line.sku) continue
    const profile = KNOWN_SKU_PACK_PROFILES.find(
      (p) => p.sku === line.sku && p.vendorMatch.test(vendor)
    )
    if (!profile) continue
    line.unit = profile.unit
    line.packSize = profile.packSize
    line.unitSize = profile.unitSize
    line.unitSizeUom = profile.unitSizeUom
    applied++
  }
  if (applied > 0) {
    console.log(
      `[invoice-ocr] applied ${applied} KNOWN_SKU_PACK_PROFILES override(s) for vendor "${vendor}"`
    )
  }
  return extraction
}

function normalizeExtraction(extraction: InvoiceExtraction): InvoiceExtraction {
  const normalized = foldFractionalPackSizes(
    normalizeCountPackLines(
      normalizeCatchWeightMeatLines(correctDrinkPacks(applyKnownSkuPackProfiles(extraction)))
    )
  )
  const { extraction: signed, flipped } = fixCreditLineSigns(normalized)
  if (flipped.length > 0) {
    console.warn(
      `Credit line(s) ${flipped.join(", ")} on ${extraction.vendorName} #${extraction.invoiceNumber} took the amount's minus sign`
    )
  }
  const { extraction: deduped, dropped } = dropDuplicatedLines(signed)
  if (dropped.length > 0) {
    console.warn(
      `Dropped line(s) ${dropped.join(", ")} read twice on ${extraction.vendorName} #${extraction.invoiceNumber}`
    )
  }
  return deduped
}

/**
 * The second-read addendum: what the first read got wrong, so the model looks
 * at those places again instead of reproducing the same misread.
 */
function rereadAddendum(problems: string[]): string {
  return `

A FIRST READ OF THIS SAME PDF FAILED THESE CHECKS:
${problems.map((p) => `- ${p}`).join("\n")}
Read the document again from the top. Check every product line against the
printed amounts, make sure no line is skipped or read twice, and make the lines
add up to the printed subtotal before you answer.`
}

function buildExtractionPrompt(problems?: string[]): string {
  const today = new Date().toISOString().slice(0, 10)
  return `You are an invoice data extraction specialist for restaurant food & beverage suppliers.
Extract ALL data from this supplier invoice PDF. Common vendors include Sysco, US Foods,
Performance Food Group, Restaurant Depot, Ben E. Keith, Individual FoodService, Premier Meats,
and similar distributors.

TODAY'S DATE IS APPROXIMATELY ${today}. Invoices are almost always dated within the last
few weeks. If you see a date that would be more than one year old (e.g. a 2-digit year,
a date printed in a template/header, a copyright year, or a reference invoice at the
bottom of a statement), it is probably NOT the invoice date — return null for that field
rather than guessing. NEVER invent a year. If only the month and day are clearly printed,
return null, not a guessed year.

IMPORTANT — For each line item you MUST extract the vendor item code / SKU number:
- Sysco: 7-digit item number (e.g. "1234567") — found in the "Item #" or "Item" column
- US Foods: 7-8 digit product code — found in the "Item#" or "Product #" column
- Individual FoodService (IFS): item code in the leftmost column
- Restaurant Depot: item number on each line
- Other vendors: look for any column labeled "Item", "Item #", "SKU", "Code", "Product #", or similar
If no item code is visible for a line item, set sku to null — but NEVER omit the sku field.

QUANTITY, PACK, and SIZE — these are FIVE separate fields on every case-goods line:
- quantity: number of cases/eaches shipped    (e.g. 10)
- unit: UoM for quantity                      ("CS" / "EA" / "LB" / "GAL")
- packSize: items per case                    (e.g. 6)
- unitSize: size of each packed item          (e.g. 64)
- unitSizeUom: UoM of unitSize                ("OZ" / "FL OZ" / "LB" / "GAL" / "CT")

CRITICAL — on Sysco, US Foods, and most distributor invoices the Pack and Size columns
print with narrow spacing and visually look FUSED (two cells "6" and "64 OZ" render as
"664 OZ"). You MUST split them using food-packaging plausibility. The pack takes the
LEADING 1–2 digits; the size is everything after, including decimals.

Worked examples — what appears on the PDF → correct split:
    "664 OZ"   → packSize=6,  unitSize=64,  unitSizeUom="OZ"    (a 64oz jug × 6 per case)
    "301 LB"   → packSize=30, unitSize=1,   unitSizeUom="LB"    (30 × 1-lb butter solids)
    "64.5 LB"  → packSize=6,  unitSize=4.5, unitSizeUom="LB"    (6 × 4.5-lb fry bags)
    "98 CT"    → packSize=9,  unitSize=8,   unitSizeUom="CT"    (9 × 8-count rolls)
    "135 LB"   → packSize=1,  unitSize=35,  unitSizeUom="LB"    (1 × 35-lb shortening tub)
    "140 LB"   → packSize=1,  unitSize=40,  unitSizeUom="LB"    (1 × 40-lb sweet onion bag)
    "125 LB"   → packSize=1,  unitSize=25,  unitSizeUom="LB"    (1 × 25-lb bulk tomato box)
    "150 LB"   → packSize=1,  unitSize=50,  unitSizeUom="LB"    (1 × 50-lb flour sack)
    "6/64 OZ"  → packSize=6,  unitSize=64,  unitSizeUom="OZ"    (some vendors print slash)
    "4/1 GAL"  → packSize=4,  unitSize=1,   unitSizeUom="GAL"

COUNT-PACKED PRODUCE — for category="Produce" on a CS line where the size column is "<N> CT"
(lettuce, tomatoes, peppers, onions, citrus, etc.), the pack is almost always 1 — the case
IS the count of items. Do NOT split a low CT number for produce. Worked examples:
    "112 CT" (produce, e.g. boston/butterhead lettuce)
              → packSize=1,  unitSize=12,  unitSizeUom="CT"    (1 case × 12 heads)
    "124 CT" (produce, e.g. romaine, propack butter lettuce)
              → packSize=1,  unitSize=24,  unitSizeUom="CT"    (1 case × 24 heads)
    "1/12 CT" or "12 CT" by itself with category=Produce
              → packSize=1,  unitSize=12,  unitSizeUom="CT"
    "248 CT" (rare, produce)
              → packSize=2,  unitSize=48,  unitSizeUom="CT"    (2 packs × 48-count, leaf greens)
The rule of thumb: if category is Produce AND unit is CS AND the CT digits read as a typical
count (12, 18, 24, 30, 36, 48), the pack is 1.

NON-PRODUCE COUNT-PACKED ITEMS — for paper goods, gloves, cups, plates, bags, foam
containers, patty paper, etc. (categories: Paper/Supplies, Cleaning, Equipment) the
fused PACK/SIZE column often shows a 4–5 digit number that's actually two columns
smushed together. Common patterns:
    "10100 CT" (gloves, 10 boxes × 100 gloves)
              → packSize=10,  unitSize=100,  unitSizeUom="CT"
    "81000 CT" (patty paper, 8 boxes × 1000 sheets)
              → packSize=8,   unitSize=1000, unitSizeUom="CT"
    "11000 CT" (t-shirt bags, 1 case × 1000 bags)
              → packSize=1,   unitSize=1000, unitSizeUom="CT"
    "1000 CT"  (single item, e.g. PET cup case of 1000)
              → packSize=1,   unitSize=1000, unitSizeUom="CT"
    "540 CT"   (5 sleeves × 40 bags, OR 1 case × 540)
              → packSize=5,   unitSize=40,   unitSizeUom="CT"  (prefer when 5×40 plausible)
    "500 CT"   (1 case × 500)
              → packSize=1,   unitSize=500,  unitSizeUom="CT"

HARD GUARDRAIL — for unit="CS", packSize MUST NOT exceed 50. The single exception:
individually-portioned condiment packets (ketchup, mustard, sauce), where a large
packSize with a small gram unitSize is real — e.g. 200 × 5.5 G mustard packets.
If your initial split would produce packSize > 50 (e.g. you were about to write
packSize=10100, packSize=540, or packSize=100), STOP and re-split: take the
leading 1–2 digits as packSize and the remaining digits as unitSize. If the
number is a single bulk count (500, 1000), the case IS one bulk pack: packSize=1.
Examples of forbidden outputs and their corrections:
    ❌ packSize=10100, unitSize=1   →   ✅ packSize=10, unitSize=100
    ❌ packSize=11000, unitSize=1   →   ✅ packSize=1,  unitSize=1000
    ❌ packSize=81000, unitSize=1   →   ✅ packSize=8,  unitSize=1000
    ❌ packSize=540,   unitSize=1   →   ✅ packSize=5,  unitSize=40
    ❌ packSize=124,   unitSize=1   →   ✅ packSize=1,  unitSize=24
    ❌ packSize=100,   unitSize=20  →   ✅ packSize=1,  unitSize=1000, unitSizeUom="CT"
       (a 1000-count cup case — see the next guardrail)

HARD GUARDRAIL — NEVER build pack fields from the product NAME. A size printed in
the product name ("CUP PET 20 OZ", "CONT FOAM 9X6.5X2.5", "LINER 40X46") describes
ONE item — it is NOT packSize, unitSize, or unitSizeUom. Pack fields come ONLY from
the Pack/Size column. Cups, lids, gloves, bags, trays, and containers are packed by
COUNT: when the size column reads "<N> CT", the pack fields are counts
(unitSizeUom="CT") — never OZ, even when the name contains an OZ size.
    ❌ "GREENO CUP PET 20 OZ", size column "1000 CT"
        → packSize=100, unitSize=20, unitSizeUom="OZ"     (volume leaked from the name)
    ✅ "GREENO CUP PET 20 OZ", size column "1000 CT"
        → packSize=1, unitSize=1000, unitSizeUom="CT"     (one case of 1000 cups)

HARD GUARDRAIL FOR LB — for unitSizeUom="LB", unitSize > 50 is essentially always a
fused PACK/SIZE mis-split. Common produce/case-goods LB sizes are 5, 10, 25, 30, 35,
40, 50. If you would write unitSize > 50 LB, STOP and re-split — the leading digit is
packSize, the rest is unitSize:
    ❌ packSize=1, unitSize=140 LB  →  ✅ packSize=1, unitSize=40  (40-lb onion bag)
    ❌ packSize=1, unitSize=125 LB  →  ✅ packSize=1, unitSize=25  (25-lb tomato box)
    ❌ packSize=1, unitSize=150 LB  →  ✅ packSize=1, unitSize=50  (50-lb flour sack)
    ❌ packSize=1, unitSize=170 LB  →  ✅ packSize=1, unitSize=70  (only if 70-lb is plausible)

Plausible size ranges to sanity-check the split (NOT hard limits — for guidance only):
    OZ: 4–256   FL OZ: 4–128   LB: 0.25–50   GAL: 0.25–10   CT: 4–2000
For unit="CS" (case goods), packSize is typically 1–30; values above 50 are very unusual
and almost always indicate a fused-column mis-split. Re-check the split if you produce
packSize>30. For Produce + CT, packSize > 2 is essentially never real — flag it by
re-splitting.

Rules:
- CATCH-WEIGHT MEAT (Premier Meats, Crystal Bay, Ben E. Keith, similar deli/butcher
  vendors; or category ∈ {Meat, Poultry, Seafood}) — these invoices typically have
  BOTH an "Order Qty" column with a case count (e.g. "9.00 CS") AND a "Shipped Qty"
  column with a pound total (e.g. "634.45 LB"). Many also list each carton's
  weighed value below the line as a comma-separated list (e.g.
  "70.45, 70.45, 71.05, 70.25, 70.45, ..."), and/or a "BX/CS TOTAL = N" footer.
  Capture all of these signals in the existing fields:
      quantity     = the LB total from the Shipped Qty column (so quantity × unitPrice
                     reconciles against extendedPrice; unitPrice is per-LB)
      unit         = "LB"
      packSize     = the case count (Order Qty / BX/CS column / footer total) as an
                     integer in [1, 30]
      unitSize     = arithmetic mean of the per-case weights when a weight list is
                     printed under the line; otherwise quantity / packSize
      unitSizeUom  = "LB"
  When the invoice shows ONLY a pound total and no case count, weight list, or BX/CS
  footer can be found, fall back to packSize=null, unitSize=null, unitSizeUom=null.
  Never guess a case count.
- If only a count appears (produce: "1 CS 24 CT"), set packSize=24, unitSize=1,
  unitSizeUom="CT".
- If the split is truly ambiguous AND no plausible interpretation exists, return
  packSize=null and unitSize=null — do not guess.
- productName must NOT contain the pack, size, UoM, SKU, item number, pallet ID, brand
  code, or any internal tracking number. Only the human-readable product name belongs
  there. Strip trailing digits that look like catalog numbers.

For line items, classify each product into one of these categories:
Meat, Poultry, Seafood, Produce, Dairy, Bakery, Beverages, Dry Goods, Frozen,
Paper/Supplies, Cleaning, Equipment, Other

DELIVERY ADDRESS — extract the Ship-To / Deliver-To / Service Address street line,
city, state, and ZIP. Do NOT include the customer's business name, attention line, or
any label — only the address itself. Do NOT use the billing address, remit-to address,
or the vendor's own address. If the invoice shows only a billing address, return null.
Format: "<street>, <city>, <state> <zip>" on a single line — e.g.
"100 Example St, Springfield, CA 90000". Common section labels to look for: "Ship To",
"Deliver To", "Delivery Address", "Service Address", "Location".

FEES AND SURCHARGES — vendors routinely add a non-product charge that appears on
the invoice between the last product line and the subtotal/total. Common labels:
"Fuel Surcharge", "Delivery Fee", "Service Charge", "Handling Fee", "CPI
Adjustment", "Recycling Fee", "Environmental Fee", "Small Order Fee". You MUST
extract each of these as its own line item, with:
  - lineNumber continuing the sequence
  - productName set to the fee label as printed (e.g. "Fuel Surcharge")
  - sku null; category "Other"
  - quantity 1, unit null, packSize/unitSize/unitSizeUom null
  - unitPrice and extendedPrice both set to the fee amount (dollars only, no %)
If the invoice shows a standalone dollar amount between the last product line
and the totals section without a clear label, extract it as "Miscellaneous
Charge" rather than dropping it — the line-sum must reconcile against subtotal.

DO NOT EXTRACT SUB-TOTAL SUMMARY ROWS. Sysco and several other vendors print
category sub-total rows between sections (e.g. "**** DAIRY ****" header, then
product lines, then a "GROUP TOTAL**** 229.62" row). These rows summarize the
preceding lines — they are NOT separate line items. Skip them entirely. Common
labels to skip:
  - "GROUP TOTAL", "GROUP TOTAL****", "DEPT TOTAL", "DEPARTMENT TOTAL"
  - "CATEGORY TOTAL", "SECTION TOTAL", "SUBTOTAL" (when not the invoice subtotal)
  - "**** DAIRY ****", "**** MEATS ****" (these are section headers, not lines)
  - "ORDER SUMMARY", "MISC CHARGES" (when followed by a label like "CHGS FOR FUEL")
The actual subtotal/tax/total go in the dedicated subtotal/taxAmount/totalAmount
fields, not as line items.

RETURNS / CREDIT MEMOS — if the document is a return, credit memo, RMA, refund,
or correction (look for headers like "CREDIT MEMO", "RETURN", "CREDIT INVOICE",
"RMA", a stamped "CREDIT" watermark, or a vendor row labeled "Returned"), set
isReturn: true and emit NEGATIVE values for every monetary field that
represents money flowing back to the buyer:
  - totalAmount, subtotal, taxAmount → all negative
  - per line item: extendedPrice negative, quantity negative
  - unitPrice: keep positive UNLESS the document explicitly prints it negative
The product of (negative quantity) × (positive unitPrice) must equal the
(negative) extendedPrice — i.e. the math still reconciles. If the document
is a regular invoice, set isReturn: false and keep all values positive
as usual. NEVER mix: a single document is either a return or a regular
invoice in this v1.

If a value cannot be determined, use null. Ensure extendedPrice = quantity * unitPrice
for each line item (fees have quantity=1 so this always holds; for returns the
identity holds with negative quantity). Number the line items starting from 1.

If the PDF appears to contain MULTIPLE invoices (e.g. a consolidated statement or a
"CoPilot Invoices" summary), extract only the single invoice whose invoice number
matches the subject/filename most closely — pick the one with the clearest header,
and ignore the others. Do not merge totals across multiple invoices.

Return valid JSON matching this schema EXACTLY (every field must be present):
{
  "vendorName": "string",
  "invoiceNumber": "string",
  "invoiceDate": "YYYY-MM-DD or null",
  "dueDate": "YYYY-MM-DD or null",
  "deliveryAddress": "string or null",
  "lineItems": [{
    "lineNumber": number,
    "sku": "string or null — REQUIRED FIELD, the vendor item/product number",
    "productName": "string (clean item name only, no pack/size/SKU)",
    "description": "string or null",
    "category": "one of the categories above or null",
    "quantity": number,
    "unit": "string or null (CS, LB, EA, GAL, etc.)",
    "packSize": "integer or null — items per case, null for by-weight",
    "unitSize": "number or null — size of each packed unit, e.g. 64.0",
    "unitSizeUom": "string or null — OZ, FL OZ, LB, GAL, CT, etc.",
    "unitPrice": number,
    "extendedPrice": number
  }],
  "subtotal": number or null,
  "taxAmount": number or null,
  "totalAmount": number,
  "isReturn": boolean
}` + (problems && problems.length > 0 ? rereadAddendum(problems) : "")
}

/**
 * Per-call time limits. The sync gives one PDF 60s in all (withConcurrency's
 * task timeout, which maxDuration = 120 and the workflow's 115s curl leave no
 * room to raise) and asks extraction to finish inside its budget (the route
 * passes 52s; `DEFAULT_BUDGET_MS` otherwise), leaving the rest for the PDF
 * upload. Before 2026-11-20 the OpenAI client waited 60s and retried twice
 * on its own, so a slow read used the whole task and the fallback never ran.
 *
 * The numbers: the only read times recorded in this repo are the route's
 * notes that reads run 10–25s and that 12 emails took 104–116s end to end
 * with extraction inside a 45s budget (2026-09-11). Every read's real time is
 * logged per call to AiUsageEvent.durationMs (feature "invoice-ocr"); check
 * it before tightening these. So the primary read gets 40s, well past the
 * longest read seen, so a long multi-page bill that used to succeed still
 * does. The fallback gets whatever is left, capped at 45s: after a fast
 * failure (429, 5xx, a cut-off answer — the outages the fallback exists for)
 * that is nearly the whole budget; after a primary that ran its full 40s it
 * is about 12s, and below `MIN_FALLBACK_MS` it is not started at all.
 */
const PRIMARY_TIMEOUT_MS = 40_000
const FALLBACK_TIMEOUT_MS = 45_000
const DEFAULT_BUDGET_MS = 52_000
/** Below this much time left, a fallback read is not started: it could not finish. */
const MIN_FALLBACK_MS = 10_000

/**
 * The model's answer could not be used as an extraction: cut off at the
 * token limit, not JSON, or not the expected shape. Worth one read on the
 * other model; if that fails too the PDF is left for the next run.
 */
export class ExtractionOutputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ExtractionOutputError"
  }
}

function asString(v: unknown): string | null {
  if (typeof v === "string") return v
  if (typeof v === "number" && Number.isFinite(v)) return String(v)
  return null
}

function asNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.replace(/[$,\s]/g, ""))
    return Number.isFinite(n) ? n : null
  }
  return null
}

/**
 * Parse and check a model's answer before anything reads it. The structure
 * must be right (an object with a `lineItems` array of objects) or it throws
 * `ExtractionOutputError`; a field of the wrong type is coerced (a number
 * printed as a string) or set to null, never invented. A null quantity or
 * price then fails the line-math check downstream and holds the invoice for
 * review instead of crashing the sync.
 */
export function parseExtraction(text: string, provider: string): InvoiceExtraction {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new ExtractionOutputError(`${provider} returned invalid JSON for invoice extraction`)
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ExtractionOutputError(`${provider} returned a non-object for invoice extraction`)
  }
  const o = raw as Record<string, unknown>
  if (!Array.isArray(o.lineItems)) {
    throw new ExtractionOutputError(`${provider} returned no lineItems array for invoice extraction`)
  }
  const lineItems = o.lineItems.map((item, i) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ExtractionOutputError(`${provider} returned line ${i + 1} as a non-object`)
    }
    const li = item as Record<string, unknown>
    return {
      lineNumber: asNumber(li.lineNumber) as number,
      sku: asString(li.sku),
      productName: asString(li.productName) ?? "",
      description: asString(li.description),
      category: asString(li.category),
      quantity: asNumber(li.quantity) as number,
      unit: asString(li.unit),
      packSize: asNumber(li.packSize),
      unitSize: asNumber(li.unitSize),
      unitSizeUom: asString(li.unitSizeUom),
      unitPrice: asNumber(li.unitPrice) as number,
      extendedPrice: asNumber(li.extendedPrice) as number,
    }
  })
  return {
    vendorName: asString(o.vendorName) ?? "",
    invoiceNumber: asString(o.invoiceNumber) as string,
    invoiceDate: asString(o.invoiceDate),
    dueDate: asString(o.dueDate),
    deliveryAddress: asString(o.deliveryAddress),
    lineItems,
    subtotal: asNumber(o.subtotal),
    taxAmount: asNumber(o.taxAmount),
    totalAmount: asNumber(o.totalAmount) as number,
    isReturn: o.isReturn === true,
  }
}

/**
 * An AbortSignal that fires after `ms`, or when `parent` does. `done()`
 * clears the timer; call it in a finally.
 */
function deadlineSignal(ms: number, parent?: AbortSignal): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`invoice read timed out after ${ms}ms`)), ms)
  const onParent = () => controller.abort(parent?.reason ?? new Error("invoice read aborted"))
  if (parent) {
    if (parent.aborted) onParent()
    else parent.addEventListener("abort", onParent, { once: true })
  }
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer)
      parent?.removeEventListener("abort", onParent)
    },
  }
}

interface CallLimits {
  timeoutMs: number
  signal?: AbortSignal
}

async function extractViaOpenAI(
  pdfBase64: string,
  fileName: string,
  limits: CallLimits,
  problems?: string[]
): Promise<InvoiceExtraction> {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) throw new Error("OPENAI_API_KEY env var is required")
  // No SDK retries: a retry is the fallback model's job, inside the budget.
  const openai = new OpenAI({ apiKey, timeout: limits.timeoutMs, maxRetries: 0 })

  const { signal, done } = deadlineSignal(limits.timeoutMs, limits.signal)
  const start = Date.now()
  let response: OpenAI.Chat.Completions.ChatCompletion
  try {
    response = await openai.chat.completions.create(
      {
        model: PRIMARY_MODEL,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "file",
                file: {
                  filename: fileName,
                  file_data: `data:application/pdf;base64,${pdfBase64}`,
                },
              },
              { type: "text", text: buildExtractionPrompt(problems) },
            ],
          },
        ],
        response_format: { type: "json_object" },
        max_tokens: 16000,
      },
      { signal, timeout: limits.timeoutMs, maxRetries: 0 }
    )
  } finally {
    done()
  }

  // Additive monitoring — wrapper never throws.
  await recordAiUsage({
    feature: "invoice-ocr",
    provider: "openai",
    model: PRIMARY_MODEL,
    inputTokens: response.usage?.prompt_tokens ?? 0,
    outputTokens: response.usage?.completion_tokens ?? 0,
    cachedTokens:
      (response.usage?.prompt_tokens_details as { cached_tokens?: number } | undefined)
        ?.cached_tokens ?? 0,
    durationMs: Date.now() - start,
  })

  const choice = response.choices[0]
  // Cut off at max_tokens: the JSON may still parse if the cut fell between
  // lines, and the invoice would be stored missing its last lines.
  if (choice?.finish_reason === "length") {
    throw new ExtractionOutputError("OpenAI extraction was cut off at the token limit")
  }
  const text = choice?.message?.content
  if (!text) throw new ExtractionOutputError("OpenAI returned empty response for invoice extraction")
  return parseExtraction(text, "OpenAI")
}

async function extractViaGemini(
  pdfBase64: string,
  limits: CallLimits,
  problems?: string[]
): Promise<InvoiceExtraction> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) throw new Error("GEMINI_API_KEY env var is required")
  const ai = new GoogleGenAI({ apiKey })

  const { signal, done } = deadlineSignal(limits.timeoutMs, limits.signal)
  const start = Date.now()
  let response: Awaited<ReturnType<typeof ai.models.generateContent>>
  try {
    response = await ai.models.generateContent({
      model: FALLBACK_MODEL,
      contents: [
        {
          role: "user",
          parts: [
            { inlineData: { mimeType: "application/pdf", data: pdfBase64 } },
            { text: buildExtractionPrompt(problems) },
          ],
        },
      ],
      config: { responseMimeType: "application/json", abortSignal: signal },
    })
  } finally {
    done()
  }

  // Additive monitoring — wrapper never throws. SDK shape varies; default to 0.
  const usage = (response as { usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; cachedContentTokenCount?: number } }).usageMetadata
  await recordAiUsage({
    feature: "invoice-ocr",
    provider: "google",
    model: FALLBACK_MODEL,
    inputTokens: usage?.promptTokenCount ?? 0,
    outputTokens: usage?.candidatesTokenCount ?? 0,
    cachedTokens: usage?.cachedContentTokenCount ?? 0,
    durationMs: Date.now() - start,
  })

  if (String(response.candidates?.[0]?.finishReason ?? "") === "MAX_TOKENS") {
    throw new ExtractionOutputError("Gemini extraction was cut off at the token limit")
  }
  const text = response.text
  if (!text) throw new ExtractionOutputError("Gemini returned empty response for invoice extraction")
  return parseExtraction(text, "Gemini")
}

/**
 * Returns true for errors that are worth retrying on the Gemini fallback:
 *   - 429 / rate limit / quota exceeded (primary provider throttled)
 *   - 5xx server errors
 *   - transient network failures and timeouts
 *   - an answer that was cut off or not the expected shape
 * Auth or validation errors (4xx other than 429) propagate up unchanged — those
 * indicate a config bug that the fallback won't fix.
 */
export function shouldFallBackToGemini(err: unknown): boolean {
  if (err instanceof ExtractionOutputError) return true
  const msg = err instanceof Error ? err.message : String(err)
  const lower = msg.toLowerCase()

  if (lower.includes("429") || lower.includes("quota") || lower.includes("rate limit") || lower.includes("insufficient_quota")) {
    return true
  }
  if (lower.includes("500") || lower.includes("502") || lower.includes("503") || lower.includes("504")) {
    return true
  }
  // The OpenAI SDK's timeout reads "Request timed out." — no "timeout" in it,
  // so before 2026-11-20 a slow primary read never fell back.
  if (
    lower.includes("econnreset") || lower.includes("etimedout") || lower.includes("fetch failed") ||
    lower.includes("timeout") || lower.includes("timed out") ||
    (err instanceof Error && (err.name === "APIConnectionTimeoutError" || err.name === "APIUserAbortError" || err.name === "AbortError"))
  ) {
    return true
  }
  return false
}

export async function extractInvoiceData(
  pdfBase64: string,
  fileName: string,
  options?: {
    /**
     * Set for a second read: what the first read got wrong (from
     * `describeMoneyProblems`). The second read goes to the OTHER model first,
     * so a misread one model makes on a layout is not simply repeated, and
     * falls back to the primary on any error (a missing key included).
     */
    rereadProblems?: string[]
    /** The caller gave up: abort whichever read is in flight, fall back to nothing. */
    signal?: AbortSignal
    /** Both reads (first model + fallback) finish inside this. Default `DEFAULT_BUDGET_MS`. */
    budgetMs?: number
  }
): Promise<InvoiceExtractionResult> {
  const problems = options?.rereadProblems
  const signal = options?.signal
  const deadline = Date.now() + (options?.budgetMs ?? DEFAULT_BUDGET_MS)
  const left = () => deadline - Date.now()
  const firstLimits = (cap: number): CallLimits => ({ timeoutMs: Math.max(1, Math.min(cap, left() - MIN_FALLBACK_MS)), signal })
  const fallbackLimits = (cap: number): CallLimits => ({ timeoutMs: Math.min(cap, left()), signal })
  /** Fall back only when the caller is still waiting and there is time to finish. */
  const canFallBack = () => !signal?.aborted && left() >= MIN_FALLBACK_MS

  if (problems && problems.length > 0) {
    try {
      const extraction = normalizeExtraction(await extractViaGemini(pdfBase64, firstLimits(FALLBACK_TIMEOUT_MS), problems))
      return { extraction, model: FALLBACK_MODEL }
    } catch (err) {
      if (!canFallBack()) throw err
      console.warn(
        `Gemini re-read failed (${err instanceof Error ? err.message.slice(0, 120) : err}), ` +
        `re-reading with ${PRIMARY_MODEL}`
      )
      const extraction = normalizeExtraction(await extractViaOpenAI(pdfBase64, fileName, fallbackLimits(PRIMARY_TIMEOUT_MS), problems))
      return { extraction, model: PRIMARY_MODEL }
    }
  }
  try {
    const extraction = normalizeExtraction(await extractViaOpenAI(pdfBase64, fileName, firstLimits(PRIMARY_TIMEOUT_MS)))
    return { extraction, model: PRIMARY_MODEL }
  } catch (err) {
    if (!shouldFallBackToGemini(err) || !canFallBack()) throw err
    console.warn(
      `OpenAI extraction failed (${err instanceof Error ? err.message.slice(0, 120) : err}), ` +
      `falling back to Gemini ${FALLBACK_MODEL}`
    )
    const extraction = normalizeExtraction(await extractViaGemini(pdfBase64, fallbackLimits(FALLBACK_TIMEOUT_MS)))
    return { extraction, model: FALLBACK_MODEL }
  }
}
