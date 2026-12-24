/**
 * Ask speed bench: runs common owner questions through the fast lane and
 * prints, per question, the lane, time to first token, time to the first part
 * the reader sees, total time and tokens, then p50/p95.
 *
 *   npm run bench:chat                                  # real OpenAI, real database
 *   npm run bench:chat -- --models gpt-5.4-mini,gpt-5.4-nano
 *   npm run bench:chat -- --mock-model                  # our own overhead only
 *   npm run bench:chat -- --mock-model --fixture-brief  # no database at all
 *   npm run bench:chat -- --account <accountId> --runs 3 --only 5
 *
 * Needs OPENAI_API_KEY (unless --mock-model) and DATABASE_URL (unless
 * --fixture-brief), e.g. `npx tsx --env-file=.env.local scripts/bench-chat.ts`.
 * Point DATABASE_URL at a copy you may read; the brief is read-only.
 *
 * What it measures and what it does not:
 *   - The brief: one cold build (every query behind it), then a warm read.
 *   - The fast lane, per question: the lane's decision, the model's first
 *     token, the first part written (verdict + figures), and the end.
 *   - An escalated question is reported as "escalated" with the time the lane
 *     took to hand over; the tool loop after it is NOT run here (it lives in
 *     the route and needs a session).
 *   - Outside a request there is no session, so the brief's inventory section
 *     (a session-bound loader) reports unavailable. The route has a session.
 *
 * One-time local setup, as for scripts/verify-chat-return.ts: tsx cannot
 * resolve `server-only`; stub it in node_modules (see that script's header).
 */
import { createHash } from "node:crypto"
import { openai } from "@ai-sdk/openai"
import type { UIMessageStreamWriter } from "ai"
import { CHAT_FAST_MODEL, CHAT_FAST_REASONING_EFFORT } from "@/lib/chat/openai-client"
import { runFastLane, type FastAnswer } from "@/lib/chat/fast-lane/run"
import { mockFastModel } from "@/lib/chat/fast-lane/mock-model"
import type { BusinessBrief } from "@/lib/chat/brief/types"

const QUESTIONS = [
  "How are sales today?",
  "How did we do yesterday?",
  "How much did we keep last week?",
  "What's our labor percent this week?",
  "What was food cost last week?",
  "How does this week compare to last week?",
  "Which store did best last week?",
  "What are my top sellers?",
  "Show me sales for the last 8 weeks",
  "Did any ingredient prices go up?",
  "Any invoices I need to look at?",
  "What do I need to reorder?",
  "Were the store checks done today?",
  "Who is working today?",
  "What's the weather this weekend?",
  "Are we more profitable than last month?",
  "What did Sysco charge us on the last invoice?",
  "How many Double Sliders did Hollywood sell on Saturday?",
  "Why was labor high yesterday?",
  "Give me a quick summary of the business",
]

interface Row {
  model: string
  q: string
  lane: "fast" | "escalated"
  why: string
  decisionMs: number
  firstTokenMs: number | null
  firstPartMs: number | null
  totalMs: number
  inTok: number
  cachedTok: number
  outTok: number
  costUsd: number
  unchecked: number
}

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? (process.argv[i + 1] ?? null) : null
}
const flag = (name: string) => process.argv.includes(`--${name}`)

function quantile(xs: number[], q: number): number | null {
  if (xs.length === 0) return null
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]
}

const NULL_WRITER: UIMessageStreamWriter = { write: () => undefined, merge: () => undefined, onError: undefined }

/** A canned answer for --mock-model: answerable questions answer, the rest hand over. */
function mockAnswer(prompt: string): FastAnswer {
  const asks = (re: RegExp) => re.test(prompt.slice(-400))
  if (asks(/Sysco|Double Slider|Why was labor|last month/i)) {
    return { lane: "needMore", needMore: "not in brief", department: "No data", verdict: "", figures: [], scope: "", show: "none", followUps: [], prose: "" }
  }
  return {
    lane: "answer",
    needMore: "",
    department: "Sales",
    verdict: "Sales are on the brief.",
    figures: [],
    scope: "All stores",
    show: "weeksSales",
    followUps: ["How did we do yesterday?"],
    prose: "This is the mock model: it measures our own overhead only.",
  }
}

async function loadBrief(): Promise<{ brief: BusinessBrief; coldMs: number | null; warmMs: number | null }> {
  if (flag("fixture-brief")) {
    const { buildPictures, buildCards } = await import("@/lib/chat/brief/build")
    const w = (label: string, netSales: number) => ({
      label, from: "2026-12-08", to: "2026-12-14", netSales, kept: netSales * 0.11,
      laborDollars: netSales * 0.24, laborPct: 0.24, foodCostDollars: netSales * 0.3, foodCostPct: 0.3,
    })
    const facts = {
      businessDay: "2026-12-16", stores: [{ id: "s1", name: "Store" }],
      today: { netSalesSoFar: 2100, priorSameTime: 2000, against: null, throughHour: 12, perStore: [] },
      windows: { yesterday: w("Yesterday", 8000), lastWeek: w("Last week", 55000) },
      weeks: Array.from({ length: 8 }, (_, i) => w(`Week ${i + 1}`, 50000 + i * 700)),
      days: [], perStore: [], topSellers: [], priceMovers: [], invoices: null, inventory: null,
      checks: null, crew: null, weather: null, caveats: [],
    }
    const text = `# BUSINESS BRIEF (fixture)\n${"Week line: net sales $55,000; kept $6,050; labor 24.0%; food cost 30.0%\n".repeat(60)}`
    return {
      brief: {
        version: 1, accountId: "fixture", businessDay: "2026-12-16", asOf: new Date().toISOString(),
        builtAt: new Date().toISOString(), stamp: "fixture", text, facts,
        pictures: buildPictures(facts), cards: buildCards(facts), unavailable: [], buildMs: 0,
      },
      coldMs: null,
      warmMs: null,
    }
  }
  const { prisma } = await import("@/lib/prisma")
  const { rebuildBusinessBrief, getBusinessBrief } = await import("@/lib/chat/brief")
  const accountId =
    arg("account") ?? (await prisma.store.findFirst({ where: { isActive: true }, select: { accountId: true } }))?.accountId
  if (!accountId) throw new Error("No account found; pass --account <id>")
  const t0 = performance.now()
  const brief = await rebuildBusinessBrief(accountId)
  const coldMs = Math.round(performance.now() - t0)
  const t1 = performance.now()
  const warm = await getBusinessBrief(accountId)
  const warmMs = Math.round(performance.now() - t1)
  if (warm.state !== "fresh") console.warn(`warm read came back "${warm.state}", not "fresh"`)
  return { brief, coldMs, warmMs }
}

async function main() {
  if (flag("fixture-brief")) {
    // No database in this mode: anything that tried to read one fails here
    // instead of reaching whatever DATABASE_URL the shell happens to carry.
    process.env.DATABASE_URL = "postgres://bench:bench@127.0.0.1:9/none"
  }
  const { computeCostUsd } = await import("@/lib/monitoring/ai-usage")
  const mock = flag("mock-model")
  const models = (arg("models") ?? CHAT_FAST_MODEL).split(",").map((m) => m.trim()).filter(Boolean)
  const runs = Number(arg("runs") ?? "1")
  const only = Number(arg("only") ?? QUESTIONS.length)
  const questions = QUESTIONS.slice(0, only)
  if (!mock && !process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set (or pass --mock-model)")

  const { brief, coldMs, warmMs } = await loadBrief()
  console.log(`\nbrief: cold build ${coldMs ?? "n/a"} ms (built in ${brief.buildMs} ms), warm read ${warmMs ?? "n/a"} ms, ` +
    `${brief.text.length} chars (~${Math.round(brief.text.length / 4)} tokens), unavailable: ${brief.unavailable.join(", ") || "none"}`)

  const rows: Row[] = []
  for (const model of mock ? ["mock"] : models) {
    for (let run = 0; run < runs; run++) {
      for (const q of questions) {
        const t0 = performance.now()
        const decision = await runFastLane({
          model: mock ? mockFastModel(mockAnswer) : openai(model),
          brief,
          history: [],
          question: q,
          promptCacheKey: `chat-fast:${createHash("sha256").update(brief.accountId).digest("hex").slice(0, 16)}`,
          reasoningEffort: CHAT_FAST_REASONING_EFFORT,
        })
        let row: Row
        if (decision.kind === "answer") {
          const r = await decision.emit(NULL_WRITER)
          const u = r.usage ?? { inputTokens: 0, outputTokens: 0, cachedTokens: 0 }
          row = {
            model, q, lane: "fast", why: "",
            decisionMs: decision.decisionMs, firstTokenMs: r.firstTokenMs, firstPartMs: r.firstPartMs,
            totalMs: Math.round(performance.now() - t0),
            inTok: u.inputTokens, cachedTok: u.cachedTokens, outTok: u.outputTokens,
            costUsd: mock ? 0 : computeCostUsd(model, u.inputTokens, u.outputTokens, u.cachedTokens),
            unchecked: r.unchecked.length,
          }
        } else {
          const u = (await decision.usage) ?? { inputTokens: 0, outputTokens: 0, cachedTokens: 0 }
          row = {
            model, q, lane: "escalated", why: decision.reason,
            decisionMs: decision.decisionMs, firstTokenMs: decision.firstTokenMs, firstPartMs: null,
            totalMs: Math.round(performance.now() - t0),
            inTok: u.inputTokens, cachedTok: u.cachedTokens, outTok: u.outputTokens,
            costUsd: mock ? 0 : computeCostUsd(model, u.inputTokens, u.outputTokens, u.cachedTokens),
            unchecked: 0,
          }
        }
        rows.push(row)
        console.log(
          `${row.model.padEnd(14)} ${row.lane.padEnd(9)} decide ${String(row.decisionMs).padStart(5)}  ttft ${String(row.firstTokenMs ?? "-").padStart(5)}  ` +
            `first ${String(row.firstPartMs ?? "-").padStart(5)}  total ${String(row.totalMs).padStart(5)} ms  ` +
            `in ${row.inTok} (cached ${row.cachedTok}) out ${row.outTok}  $${row.costUsd.toFixed(5)}` +
            `${row.unchecked ? `  UNCHECKED ${row.unchecked}` : ""}  ${row.q}${row.why ? `  [${row.why}]` : ""}`,
        )
      }
    }
  }

  console.log("\nsummary (ms)")
  for (const model of [...new Set(rows.map((r) => r.model))]) {
    const mine = rows.filter((r) => r.model === model)
    const fast = mine.filter((r) => r.lane === "fast")
    const fmt = (xs: number[]) => `p50 ${quantile(xs, 0.5) ?? "-"}  p95 ${quantile(xs, 0.95) ?? "-"}`
    console.log(
      `${model}: ${fast.length}/${mine.length} answered fast  ` +
        `| first token ${fmt(mine.flatMap((r) => (r.firstTokenMs === null ? [] : [r.firstTokenMs])))} ` +
        `| first part ${fmt(fast.flatMap((r) => (r.firstPartMs === null ? [] : [r.firstPartMs])))} ` +
        `| fast total ${fmt(fast.map((r) => r.totalMs))} ` +
        `| escalation handover ${fmt(mine.filter((r) => r.lane === "escalated").map((r) => r.decisionMs))} ` +
        `| over 5s: ${fast.filter((r) => r.totalMs > 5000).length} ` +
        `| $ total ${mine.reduce((a, r) => a + r.costUsd, 0).toFixed(4)}`,
    )
  }
  process.exit(0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
