import { MockLanguageModelV3, simulateReadableStream } from "ai/test"
import { fastAnswerSchema, type FastAnswer } from "./run"

/**
 * A stand-in for the fast-lane model that streams a fixed JSON answer.
 *
 * For tests and for `npm run bench:chat -- --mock-model`, which uses it to
 * measure only our own overhead (brief, cache, queries, stream plumbing) with
 * the model's time held at a known constant. Never imported by the route.
 */
export function mockFastModel(
  answer: FastAnswer | ((prompt: string) => FastAnswer),
  opts: { firstTokenDelayMs?: number; chunkDelayMs?: number; chunkSize?: number; inputTokens?: number } = {},
): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doStream: async ({ prompt }) => {
      // Serialised in SCHEMA order, as the real model generates it, so the
      // lane's head-before-prose streaming is exercised as it runs live.
      const a = typeof answer === "function" ? answer(JSON.stringify(prompt)) : answer
      const text = JSON.stringify(
        Object.fromEntries(Object.keys(fastAnswerSchema.shape).map((k) => [k, a[k as keyof FastAnswer]])),
      )
      const size = opts.chunkSize ?? 12
      const deltas: string[] = []
      for (let i = 0; i < text.length; i += size) deltas.push(text.slice(i, i + size))
      const promptChars = JSON.stringify(prompt).length
      return {
        stream: simulateReadableStream({
          initialDelayInMs: opts.firstTokenDelayMs ?? 0,
          chunkDelayInMs: opts.chunkDelayMs ?? 0,
          chunks: [
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "t" },
            ...deltas.map((delta) => ({ type: "text-delta" as const, id: "t", delta })),
            { type: "text-end", id: "t" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: {
                inputTokens: {
                  total: opts.inputTokens ?? Math.round(promptChars / 4),
                  noCache: opts.inputTokens ?? Math.round(promptChars / 4),
                  cacheRead: 0,
                  cacheWrite: 0,
                },
                outputTokens: { total: Math.round(text.length / 4), text: Math.round(text.length / 4), reasoning: 0 },
              },
            },
          ] as never[],
        }),
      }
    },
  })
}
