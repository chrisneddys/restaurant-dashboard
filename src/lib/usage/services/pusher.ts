// Pusher's channels API, through the signed request the Screens page already
// makes. Reference: https://pusher.com/docs/channels/library_auth_reference/rest-api/
import { openTvChannels } from "@/lib/screens/push"
import { failed, notConnected, safely, type ReadResult } from "./types"

export const readPusher = safely("pusher", async (): Promise<ReadResult> => {
  const open = await openTvChannels()
  if (open === "off") return notConnected("pusher")
  if (open === null) return failed("pusher", "did not answer")
  return { service: "pusher", ok: true, readings: [{ service: "pusher", metric: "connections", value: open }] }
})
