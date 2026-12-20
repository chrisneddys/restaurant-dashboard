/**
 * The Ask surface's own entry point — a SECOND public barrel, deliberately
 * separate from `@/components/counter`.
 *
 * ## Why these five are not in the main barrel
 *
 * They were, and it cost every Counter route ~40 KB of JavaScript it never
 * ran. `ask-surface.tsx` imports `@/lib/counter/use-ask`, which imports
 * `useChat` from `@ai-sdk/react` and `DefaultChatTransport` from `ai`. The
 * main barrel is imported by 103 files — every page client takes `Section`,
 * `Strip`, `Table` from it — and a barrel is one module graph, so all 42
 * rebuilt routes pulled the AI SDK in whether or not they rendered anything
 * that used it. Measured: `/m/alerts` and `/dashboard/alerts` were 2.6 KB
 * apart at ~344 KB gzipped, and every `/m/**` route was ~1.8x its budget.
 *
 * `next.config.ts`'s `optimizePackageImports` cannot help here — it rewrites
 * imports of npm PACKAGES, and `@/components/counter` is a path alias.
 *
 * ## What belongs here
 *
 * Anything under `ask/`. Three pages render one of these directly (the two
 * Ask pages and the two overview clients); everything else reaches the ⌘K
 * palette through `AppShell`, which loads it on demand rather than importing
 * it eagerly — see the `next/dynamic` call there.
 *
 * `tests/components/counter/boundary.test.ts` holds this file to the same
 * completeness rule the main barrel has: every `ask/*.tsx` must be re-exported
 * from exactly one of the two barrels, so a new file cannot end up reachable
 * only by a deep path.
 */
export { AskSurface } from "./ask-surface"
export { AskBar } from "./ask-bar"
export { AskSheet } from "./ask-sheet"
export { AskAnswerPane, AskAnswerBody } from "./ask-answer"
export { AskComposer } from "./ask-composer"
export { Stopped } from "./stopped"
export { TurnFoot } from "./turn-foot"
/*
 * The reading log an answer shows while it is worked out.
 *
 * HERE RATHER THAN IN `surface/`, and that placement is load-bearing: it
 * imports `TOOL_LABELS`, ~300 lines of label data, and the main barrel is
 * imported by ~100 files. Exported from there it put that map into all 42
 * Counter routes and pushed two phone routes back over budget — the same
 * defect, one size down, that splitting this entry point out fixed in the
 * first place. It belongs with the Ask code, which already loads the labels.
 */
export { Thinking } from "./thinking"
/*
 * The chart-and-table half of an answer.
 *
 * Only the WRAPPER is here. `ask-show.tsx` imports nothing but `next/dynamic`
 * and a type; `ask-show-body.tsx`, which it loads on demand, imports `Chart`,
 * `Table` and `Section`, and is deliberately NOT exported — for the same
 * reason `ask-mount` is not. Exporting the body would let this barrel's
 * consumers (which include the two OVERVIEW clients) import the chart geometry
 * eagerly and undo the split. `tests/components/counter/boundary.test.ts`
 * exempts it by name with this reason.
 */
export { AskShow } from "./ask-show"
/* The second pass (2026-09-07): the Read row and its drawer, the cache tag. */
export { ReadRow, HowIGotHere, CacheTag } from "./read-row"
/*
 * ChrisnEddys AI, "A · Thread" (owner-approved 2026-12-20): the screens both
 * Ask pages draw. The morning brief and the `.convs` rail they replace are
 * gone — "Right now" (`AskStart`, from GET /api/chat/brief) and Past answers
 * (`PastAnswers`) are what an empty Ask and the history are now.
 *
 * `PastAnswers` and `AskVoice` are lazy WRAPPERS: their bodies
 * (`past-answers-body`, `ask-voice-body`) load through `next/dynamic` and are
 * deliberately not exported, for `ask-show-body`'s reason below.
 */
export { AskHead } from "./ask-head"
export { AskStart, PickUp, RightNowHold, RightNowRows } from "./ask-start"
export { AskThread, ThreadHold } from "./thread"
export { ThreadAnswer, ThreadThinking } from "./thread-answer"
export { PastAnswers, preloadPastAnswers } from "./past-answers"
export { AskVoice } from "./ask-voice"
export { PhoneComposer } from "./phone-composer"
/*
 * The rail's five glyphs. Pure inline SVG, no data and no imports, and here
 * only because the completeness rule above is the point of the rule: a file
 * reachable by a deep path alone is a file nobody knows is public. The phone
 * client already imports `ListGlyph` from it.
 */
export {
  PlusGlyph,
  DotsGlyph,
  PenGlyph,
  TrashGlyph,
  ForkGlyph,
  ListGlyph,
} from "./rail-glyphs"
/*
 * `thread-actions.tsx` is DELIBERATELY NOT EXPORTED HERE, for the same kind of
 * reason `ask-mount.tsx` is not: what it reaches must not reach everything
 * that imports this barrel.
 *
 * It calls `renameAskThread`/`deleteAskThread` in
 * `@/lib/counter/actions/conversation`, a `"use server"` module whose graph
 * runs through `@/lib/auth` to `@/lib/prisma`. This barrel is imported by the
 * two OVERVIEW clients as well as the two Ask ones — they take `AskBar` and
 * `AskSheet` from it — and an overview page has no business carrying a
 * reference to Prisma-backed actions it never calls. It is not theoretical:
 * exporting it here failed `tests/app/counter-overview.test.tsx` and its phone
 * twin outright, both with "DATABASE_URL is required", raised while merely
 * importing the module.
 *
 * The two Ask clients import it by path. `tests/components/counter/boundary.test.ts`
 * exempts it by name, beside `ask-mount`, with this reason.
 */
