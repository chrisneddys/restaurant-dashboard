import { selectFiledReturn, splitProvenance, type FiledReturn } from "./return"
import { checkAnswerNumbers } from "./verify-numbers"

interface StoredCall {
  toolName: string
  args: unknown
  result: unknown
}

/**
 * THE FILED RETURN, RECOVERED FROM WHAT WAS ALREADY STORED.
 *
 * This adapter used to say, in its own words:
 *
 *   > `ChatMessage` persists the prose and the tool names; the `FiledReturn`
 *   > — the verdict and the figures the strip was built from — is not stored
 *   > anywhere.
 *
 * That was wrong, and wrong in the direction that costs the reader something:
 * `fileReturn` is a TOOL, every tool call is persisted with its arguments and
 * its result, and the result of `fileReturn` IS the `FiledReturn`. Counted in
 * the live database: 88 tool-call rows, **39 of them `fileReturn`** — one per
 * answered thread — each carrying the verdict, the figures with their deltas
 * and directions, and the follow-ups. The loader was reading those rows to
 * take `toolName` off them and discarding the rest.
 *
 * So re-opening your own thread showed prose with the numbers stripped out of
 * it, and a link sent to a manager was an answer with its figures missing.
 * Nothing is re-run and nothing is re-asked: the strip is the one that was
 * filed, read back.
 *
 * ONE PARSER, NOT TWO. `selectFiledReturn` already normalises this shape off a
 * live message part — it caps figures at three, drops a figure missing a value
 * or a label, and takes the LAST filing when the model corrected itself. A
 * stored row is handed to it as a settled part rather than parsed again here,
 * so a restored answer and a live one cannot disagree about what was filed.
 * `result` before `args`: `output` is what the live path reads, and `args` is
 * the fallback for a row written before the two were the same object.
 */
export function filedFrom(
  calls: readonly StoredCall[],
): FiledReturn | null {
  return selectFiledReturn(
    calls
      .filter((c) => c.toolName === "fileReturn")
      .map((c) => ({
        type: "tool-fileReturn",
        toolName: "fileReturn",
        state: "output-available",
        output: c.result ?? c.args,
      })),
  )
}

/**
 * The answer check, over the stored rows — the same `checkAnswerNumbers` a
 * live turn runs on its stream, so a thread reopened tomorrow flags exactly
 * what it flagged today.
 *
 * A forked answer keeps its filed figures but not the lookups behind them, so
 * there is nothing left to check it against: the fork writes down what the
 * original's own check said (`carryCheck`), and that is read back.
 */
export function uncheckedFromCalls(
  calls: readonly StoredCall[],
  filed: FiledReturn | null,
  text: string,
): string[] {
  for (const c of calls) {
    const carried = c.toolName === "fileReturn" ? (c.result as { [CARRIED]?: unknown } | null)?.[CARRIED] : undefined
    if (Array.isArray(carried)) return carried.filter((x): x is string => typeof x === "string")
  }
  const parts = calls.map((c) => ({
    type: `tool-${c.toolName}`,
    toolName: c.toolName,
    state: "output-available",
    output: c.result,
  }))
  return checkAnswerNumbers(parts, filed, splitProvenance(text).body).unchecked
}

/** The key a forked `fileReturn` keeps the original's check result under. */
const CARRIED = "checkedInOriginal"

/** A filed return's stored result, with what the original's check found written on it. */
export function carryCheck(result: unknown, unchecked: readonly string[]): unknown {
  return result && typeof result === "object" && !Array.isArray(result) ? { ...result, [CARRIED]: [...unchecked] } : result
}
