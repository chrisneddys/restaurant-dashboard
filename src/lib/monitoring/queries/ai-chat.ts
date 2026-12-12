// AI spend + chat-turn analytics (AiUsageEvent, ChatTurn).
//
// EVERY QUERY HERE TAKES AN ACCOUNT, AND THAT IS NEW.
//
// Until 2026-09-19 not one of them had a tenant filter, and
// `getRecentNonOkChatTurns` returned `userMessage` and `assistantMessage`
// verbatim — one operator's typed questions and another operator's dollar
// figures in the same list. Nothing called these five, which is the only
// reason it was not a live leak; a barrel export with no filter is a landmine
// rather than a bug, so the fix is a REQUIRED parameter, not an optional one.
// A future caller now has to say whose rows it wants.
//
// Neither table carries an `accountId` column, so ownership is resolved the
// same way `adapters/monitoring-tabs.ts` resolves it: through whichever of the
// two nullable owner columns the row has. A row with neither belongs to no
// tenant and is nobody's to read.

