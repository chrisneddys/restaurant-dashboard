/**
 * Sign out, fetching next-auth's client only when the button is pressed.
 * Imported at the top of the rail, it was tens of KB on every page of the app
 * for a button almost nobody presses.
 */
export async function signOutToLogin(): Promise<void> {
  const { signOut } = await import("next-auth/react")
  await signOut({ callbackUrl: "/login" })
}
