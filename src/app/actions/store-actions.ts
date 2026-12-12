// Re-export shim — see docs/refactor-playbook.md.
// IMPORTANT: do NOT add `"use server"` here — Next.js erases re-exports from
// `"use server"` modules and produces "module has no exports at all" at build.

export {
  createStore,
  updateStore,
  deleteStore,
} from "./store/crud-actions"

