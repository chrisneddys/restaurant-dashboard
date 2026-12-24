import { z } from "zod"
import { SHOWABLE_TOOLS } from "../present"
import type { ChatTool } from "./types"

/**
 * A presentation tool, not a data tool. It reads nothing and touches no
 * owner-scoped resource — `execute` echoes its input so the payload lands on
 * the message as a `tool-fileReturn` part, which is what the client renders
 * the Answer Block from.
 *
 * See `docs/superpowers/specs/2026-08-19-chat-answer-block-design.md`.
 */

export { RETURN_DEPARTMENTS } from "../departments"
import { RETURN_DEPARTMENTS } from "../departments"

/*
 * The lengths are stops for runaway text, not style. A value past one fails the
 * whole filing, and the answer loses its headline, so they sit well above what
 * the descriptions ask for: "Premier Deli Services #903819" is a fair label.
 */
const figureSchema = z
  .object({
    value: z
      .string()
      .min(1)
      .max(40)
      .describe(
        'The number, already formatted the way it should read: "$48,912", "1,204", "66.2%". Never a bare float.',
      ),
    label: z
      .string()
      .min(1)
      .max(80)
      .describe('What the number is, in two or three words: "Net sales", "Avg ticket", "Food cost".'),
    delta: z
      .string()
      .max(40)
      .optional()
      .describe('Change against the comparison period, formatted: "+6.4%", "-1.8pt", "+3".'),
    direction: z
      .enum(["up", "down"])
      .optional()
      .describe(
        'Whether the delta is good or bad for the owner, NOT its arithmetic sign. Produce spend rising 14% is "down" because paying more is worse. Sales rising is "up". Omit when the delta carries no judgement.',
      ),
  })
  .strict()

const parameters = z
  .object({
    verdict: z
      .string()
      .min(1)
      .max(300)
      .describe(
        "One sentence that answers the question, leading with the answer. This is set large at the top of the block, so keep it under about twenty words and let the figures carry the numbers.",
      ),
    department: z
      .enum(RETURN_DEPARTMENTS)
      .describe(
        'Which desk the answer came from. Use "No data" when the question is out of scope or nothing could be grounded — that renders the refusal form.',
      ),
    scope: z
      .string()
      .max(160)
      .optional()
      .describe('What the answer covers: "Hollywood · Aug 11 – 17", "3 stores · Mar 2026".'),
    figures: z
      .array(figureSchema)
      .max(3)
      .describe(
        "The one to three numbers the answer turns on, most important first. File one figure for a single-fact question and none at all when the department is No data.",
      ),
    followUps: z
      .array(z.string().min(1).max(200))
      .max(3)
      .optional()
      .describe(
        "Up to three questions this answer makes worth asking next, each phrased the way the owner would type it and each answerable by the tools you have. Omit rather than pad.",
      ),
    show: z
      .array(z.enum(SHOWABLE_TOOLS))
      .max(2)
      .optional()
      .describe(
        "Names of tools you called this turn whose chart or table should be drawn under the figures, most useful first. Pick one when the shape of the data is the point — a trend, a ranking, a per-item table. Omit for a single-fact answer; the picture is already built from the rows, so naming a tool costs nothing but a tool you did not call draws nothing.",
      ),
  })
  .strict()

type FileReturnInput = z.infer<typeof parameters>

export const fileReturn: ChatTool<typeof parameters, FileReturnInput> = {
  name: "fileReturn",
  description:
    "File the answer for display. Call this exactly once per turn, after the data tools have returned, in the same response as your paragraph. It renders the headline verdict and the figure strip at the top of your answer, so the numbers you pass here are the ones the owner reads first. Every value must come from a tool result in this same turn.",
  parameters,
  // Presentation only: the input IS the result. No ctx use, no data access.
  async execute(args) {
    return args
  },
}
