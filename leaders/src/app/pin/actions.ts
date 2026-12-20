"use server"

import { cookies } from "next/headers"
import { redirect } from "next/navigation"
import { COOKIE, MAX_AGE, makeToken, pinOk } from "@/lib/pin"

export type PinState = { error?: string }

export async function enterPin(_prev: PinState, form: FormData): Promise<PinState> {
  const typed = String(form.get("pin") ?? "")
  if (!pinOk(typed)) {
    // Slows guessing down a little; a four-digit PIN is a lock, not a vault.
    await new Promise((r) => setTimeout(r, 800))
    return { error: "That PIN isn't right" }
  }
  const jar = await cookies()
  jar.set(COOKIE, makeToken(), { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", maxAge: MAX_AGE, path: "/" })
  redirect("/")
}

export async function leave() {
  const jar = await cookies()
  jar.delete(COOKIE)
  redirect("/pin")
}
