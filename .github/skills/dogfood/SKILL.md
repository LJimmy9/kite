---
name: dogfood
description: Dogfood kite by role-playing new users who each build a realistic example app from the README and public API, then turn their friction logs into a prioritized report. Use when asked to dogfood, try the API as a user, find friction, or find clarity and performance gaps.
---

# Dogfood kite as new users

Parallel "new users" each build one app in `.dogfood/<app>/` (gitignored scratch; the repo keeps one example, `demo/demo.ts`) without changing the library. Their friction logs show where the docs, names, API shape and performance fall short.

## Workflow

1. **Pick 4 personas and apps** that stress different parts of the API, and skip the ground `demo/demo.ts` already covers (switches, a drag-to-reorder list, an animated chart, particles, toasts, a sheet). Proven mix:

   | App | Persona | Stresses |
   |---|---|---|
   | `notes` | React dev (JSX, useState, controlled inputs) | text entry, editing, search, persistence, undo/redo |
   | `market-watch` | fintech front-end dev | per-frame updates, live sorting, sparklines, number formatting, flashing cells |
   | `data-grid` | enterprise / AG Grid dev | 100k rows, 2-axis virtual scrolling, sort/filter, inline editing, column resize, keyboard navigation |
   | `arcade` | hobby game dev (PixiJS, raw canvas) | free x/y positioning, fixed-timestep loop, particle pools, screens and menus |

   Other good ones: a chat client (variable-height rows, streaming text), a form wizard (validation, focus), a kanban board (drag between columns), a dashboard with charts, a file tree (deep nesting, expand/collapse), a markdown renderer (word wrap, rich text), a code editor (keyboard/IME, caret, selection, incremental highlighting), and phone-first versions of any of these (touch, on-screen keyboard, safe areas, 4x CPU throttling).

2. **Launch one `general-purpose` agent per app, all in background, in parallel**, using the brief template below. Don't give them hints about the API; finding things out is the point.

3. **Integrate** once all of them finish:
   - Run `npm run typecheck` and `npm run test:alloc` at the root (the library must be untouched), then each app's own typecheck and `scripts/test-alloc.ts`.
   - Bundle each app with esbuild (as `scripts/build-demo.ts` does for the demo) and record the sizes.
   - Open each app in a browser, or drive it in headless Chrome with `scripts/cdp.ts` (as `scripts/check-demo.ts` does), and check that it renders, responds to input, goes idle, and allocates nothing while animating. Node cannot stand in for this: see the Chrome learnings below.

4. **Report**: merge the `.dogfood/<app>.md` logs into a single prioritized list.
   - De-duplicate: friction hit by 2 or more users ranks first.
   - Split it into **API gaps**, **clarity/docs**, and **performance**.
   - For each item give the evidence (which apps, error text, `file:line`), the suggested fix, and its cost in runtime and bundle size.
   - Fixes must stay non-breaking and zero-allocation.

## Brief template (one per agent)

```text
You are role-playing a NEW USER of "kite", an allocation-free TypeScript standard library, building a real
app with it and keeping an honest friction log. Persona: <persona and their habits/expectations>.

## Repo
Monorepo root: <absolute path>. Packages: packages/mem (@kite/mem) and packages/gpu (@kite/gpu).
Existing example: demo/demo.ts (one page of small UIs: springs, glides, drag, a chart, particles, toasts, a
sheet), its headless test demo/test-alloc.ts, and scripts/build-demo.ts, which packs it into demo.html.

## Learn like a real user, and log as you go
1. Read README.md first. 2. Then packages/*/src/index.ts exports and the doc comments in the source.
3. Then the demo. Every time you are confused, guess wrong, hit a type error, need to read
library source to understand something, write a workaround, or notice a perf cost, write it down
IMMEDIATELY with what you tried and what happened.

## Your app: "<app>"
Folder: .dogfood/<app> (not a workspace: no package.json needed).
Features: <concrete feature list, with scale targets such as row, item or particle counts>.

## Files to create
index.html (a canvas and a module script, like the page scripts/build-demo.ts writes), src/*.ts,
scripts/test-alloc.ts (mirror demo/test-alloc.ts: headless correctness checks plus a steady-state
zero-allocation check of state ops and a headless Ui frame; run with `node --expose-gc`). Measure and
report <the relevant timings>.

## Rules
- ONLY create/edit files inside .dogfood/<app>. Do NOT edit packages/, demo/, scripts/, root package.json,
  package-lock.json or README.md. Real users can't change the library, so work around gaps and log them.
- Do NOT run npm install. @kite/*, esbuild and typescript already resolve from the root node_modules.
  Typecheck with `npx tsc` (flags from the root package.json's typecheck script), test with
  `node --expose-gc scripts/test-alloc.ts`, bundle with
  `npx esbuild src/main.ts --bundle --minify --format=esm --outfile=dist/main.js`, report its size (raw + gzip).
- Only read files tracked by git (`git ls-files`). Don't commit.
- Goal: typecheck passes, test-alloc passes with ~0 steady-state heap growth, the bundle builds, and the
  code is readable, as a good user would write it. Time-box: working and idiomatic, not perfect.

## Deliverable
Write the friction log to .dogfood/<app>.md with these sections:
1. App summary (features done/skipped, files, LOC, bundle raw/gzip, test numbers, timings).
2. What went smoothly.
3. Friction: numbered items, each: what I tried -> what happened -> workaround -> severity
   (blocker/high/medium/low) -> suggested library or docs fix. Quote exact errors and cite file:line.
4. Clarity improvements (naming, docs, README, examples).
5. Performance observations (measured numbers) and allocation surprises.
6. Top 3 recommendations.
Final message: concise summary of the top friction items and the log path.
```

## Learnings

- The library has zero runtime dependencies, so agents can resolve `@kite/*` through the root `node_modules` junctions without installing anything. Only the orchestrator runs `npm install`.
- On Windows PowerShell 5.1, have agents write files with the create/edit tools or `[IO.File]::WriteAllText(path, text, (New-Object Text.UTF8Encoding($false)))`. `-Encoding ascii` corrupts the non-ASCII characters in the sources.
- Logs in `.dogfood/` are gitignored scratch output. Only the merged report's conclusions should end up in the code or docs.
- Check font and atlas changes in a real browser. Headless runs use fixed 0.6 em metrics and never set
  `ctx.font`, so a malformed canvas font string (e.g. a leading space, which the canvas silently ignores, keeping
  the previous font) passes every test and only shows as wrong faces and broken kerning on screen.
- For a mobile round, let agents copy (not import) an existing desktop app's core (parser, tokenizer) so their
  time goes into touch, on-screen keyboards, safe areas and throttled-CPU performance rather than re-deriving it.
- Flaky "retained heap" checks with 0 GCs during the run are V8, not the app: a forced `gc()` flushes compiled
  caches (bytecode, feedback) that the measured run rebuilds. Re-warm a few iterations after the forced GC, and
  count only data spaces (`v8.getHeapSpaceStatistics()` minus code/trusted). md-viewer's test went from 1-in-5
  failures to 0 in 15. Run a suspect test 10+ times, and A/B it against the change, before blaming the change.
- Keep hot library methods that take fractional numbers tiny (well under ~27 bytes of bytecode). V8 always inlines
  those; a bigger one is inlined only while the caller's inlining budget lasts, and when it isn't, every fractional
  argument is boxed (16 B a call). Overloading `scroll(px)` with a slot form cost md-mobile 22 B a frame until the
  slot form moved to its own method (`scrollSlot`). Put new behaviour in new methods, not in branches of hot ones.
- Node's zero-allocation checks miss what Chrome's 31-bit small integers box. Half of all 0xRRGGBBAA colours are
  past 2^30: in Chrome each became a heap number wherever it met a boolean (`pressed && colour`), crossed a call or
  sat in a module-level `let`, which cost 390 B a frame while anything was hovered and passed every Node test.
  Measure in Chrome as well (`npm run demo:check` samples allocations by function over the DevTools Protocol).
- Measure a page from outside. Wrapping `ui.frame` on the instance to time it changes the Ui's shape, V8 discards the
  code compiled for the old one, and the profile then shows kilobytes a frame that the unmeasured page never
  allocates. Wrap `requestAnimationFrame` before the page loads instead, and warm up for ten seconds at 60 fps
  before sampling: until V8's top tier has the hot functions, its lower tiers box every fraction.
- A click that draws at once (mount does, to keep the user activation) must call off the frame already requested,
  or each click during an animation leaves one more chain of frames running: 3 clicks, 3 draws per refresh. Only
  counting frames against display refreshes in a real browser showed it.
- Colours kept as fields of an object (`C.blue`) are a trap of the same family: a field holding a number past 2^30
  is stored unboxed, so every read makes a heap number until V8's top tier folds the read away, and a click that
  takes a new branch throws that code out again. The demo's chart allocated 290 B a frame after one bar was pinned,
  and passed until then. Top-level `const`s are read as they are, in every tier.
- A finger's pointer leaves the canvas at the moment it lifts, before the frame that handles the lift is drawn. A
  drop that read the pointer then (`dragX`/`dragY`) saw nonsense, so pull-to-dismiss never closed, while list
  reordering (which acts during the drag) hid the bug. Test every gesture's release with touch events, not only
  with the mouse; `scripts/check-demo.ts` drives a 390 × 844 phone that way.
- Draggable things inside a scrolling page swallow the scroll on a phone unless they wait for a hold
  (`ui.drag(id, 220)`, `ui.toggle()`): rows of songs covered a third of the screen and the page could not be
  swiped from there. But a hold everywhere is dead time nobody can see: ask for it only where the swipe could be a
  scroll (mount starts sideways swipes, and any swipe where nothing scrolls, at once) and give lists a grip that
  drags immediately.
- A native element pinned over the canvas eats the touches that land on it, so the page can't be scrolled from
  there, and shows through anything the canvas draws over it. Keep it `pointer-events: none` until focused, and
  hide it (drawing its text on the canvas) under sheets and menus.
- A code path the test machine's GPU never takes is an untested path: the shader for GPUs without dual-source
  blending had a parse error (a blank canvas on such phones) that every check passed over, because desktop Chrome
  always offers the feature. Hide adapter features before the page loads (`Page.addScriptToEvaluateOnNewDocument`)
  and compare a screenshot; crash the GPU process (`Browser.crashGpuProcess`) to see a lost device. After that
  crash the 2D canvas that holds the glyphs comes back blank, later than the device and not always with an event.
- Chrome is one engine. WebKit draws a character it has no glyph for (DEL, U+007F) as a box that it measures as
  having no height, and that ink landed on the glyphs next to it in the atlas: clip every glyph to its cell, and
  run the page in a WebKit build too (Playwright ships one, with WebGPU, that needs no Safari setting).
- The WebGL2 fallback is the same kind of unseen path: hide `navigator.gpu` before the page loads to take it,
  compare the picture with WebGPU's, and lose the context (`WEBGL_lose_context`) to see it rebuilt. A canvas
  keeps the kind of context it first gave out, so a running page changes renderer on a new canvas.
  `npm run demo:check -- --webgl2` runs every check on the fallback.
  Playwright's Firefox build takes it for real: it has `navigator.gpu` but gives no adapter.
- A/B cheaply: back up `packages/gpu/src`, hand-revert only the per-frame paths you changed, run 16 trials, restore.
  md-mobile's touch-scroll check fails ~1 run in 6 (30–50 B/iteration) with or without the round-4 changes.
