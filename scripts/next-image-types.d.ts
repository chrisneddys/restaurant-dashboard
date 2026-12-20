/*
 * The image-import types `next-env.d.ts` gives the app (`import logo from
 * "…/logo.png"`). `tsconfig.scripts.json` includes only `scripts/**`, so a
 * script that reaches a component importing an image (bench-chat.ts → the
 * Ask brief → `@/components/counter` → the logo) needs them declared here.
 */
/// <reference types="next/image-types/global" />
