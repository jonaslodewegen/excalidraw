# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## Project Structure

Excalidraw is a pnpm workspaces monorepo:

- `packages/excalidraw/`: the React component library published as `@excalidraw/excalidraw`
- `packages/element/`: element model, geometry, binding and `Scene`
- `packages/history/`: `Store`, deltas and undo/redo history
- `packages/common/`, `packages/math/`, `packages/utils/`: shared helpers, geometry primitives and export utilities
- `packages/sloppy/`: hand-drawn shape generation, ported from roughjs
- `packages/fractional-indexing/`, `packages/laser-pointer/`: small standalone libraries
- `excalidraw-app/`: the excalidraw.com app (collaboration, Firebase, PWA, local persistence)
- `examples/`: integration examples (Next.js, browser script)
- `dev-docs/`: Docusaurus docs site, with its own lockfile

Editor features belong in `packages/*`. App-only features belong in `excalidraw-app/`.

## Commands

Requires Node >= 22.13 and pnpm >= 11 (see `packageManager` in `package.json`).

```bash
pnpm install              # Install dependencies
pnpm start                # Dev server, port 3001 (VITE_APP_PORT in .env.development)
pnpm build                # Build the app
pnpm build:packages       # Build all packages in dependency order

pnpm test:app --watch=false                    # All tests (plain `pnpm test` starts watch mode)
pnpm test:app path/to/file.test.tsx --watch=false        # One file
pnpm test:app path/to/file.test.tsx -t "name" --watch=false   # One test by name
pnpm test:update          # All tests once, updating snapshots
pnpm test:coverage        # Tests with coverage thresholds

pnpm test:typecheck       # tsc
pnpm test:code            # ESLint (--max-warnings=0)
pnpm test:other           # Prettier check for css/scss/json/md/html/yml
pnpm test:all             # Typecheck, ESLint, Prettier and tests
pnpm fix                  # Auto-fix Prettier and ESLint issues
```

Run `pnpm test:update` before committing and review the snapshot diff, since the command accepts every change. PR CI runs `test:other`, `test:code` and `test:typecheck`.

To see the full DOM in testing-library failures, run with `VITE_DEBUG_DOM=true`.

PR titles must be semantic and scoped, e.g. `fix(editor): ...`. CI allows the scopes `app`, `editor`, `packages/excalidraw`, `packages/utils`, `docker` and `repo`.

## Fork Workflow

This is a personal fork. `upstream` is `excalidraw/excalidraw` and `origin` is the fork.

- `master` is a clean mirror of upstream. Never commit to it directly.
- `custom` holds all fork changes, and pushing to it deploys.
- New features branch from `custom` and merge back into it.

```bash
# Pull upstream changes
git fetch upstream
git switch master && git merge --ff-only upstream/master && git push origin master
git switch custom && git merge master   # resolve conflicts, run tests, then push to deploy

# Start a new feature
git switch -c feat/next-thing custom
```

Merge rather than rebase, because `custom` is pushed and shared.

### Expected upstream merge conflicts

Most fork code lives in new files (`excalidraw-app/scenes/`, `excalidraw-app/drive/`, `excalidraw-app/customizations/`, `packages/excalidraw/tests/sizeSnapping.test.tsx`, `packages/excalidraw/tests/axisSnapping.test.tsx`, and the static pages in `public/about/`, `public/privacy/`, `public/terms/` and `public/site.css`), which never conflict. These upstream files carry fork edits and may conflict when upstream changes them. Keep this list current when a feature touches another upstream file (check with `git diff --name-status master...custom | grep -v '^A'`).

- `packages/excalidraw/snapping.ts`: same-size guides. Adds the `SizeSnapLine` type to the `SnapLine` union, the size helpers (`getSizeReferences`, `getNearestSizeDelta`, `pickSnapOffset`, `createSizeSnapLines`), and size snapping inside `snapResizingElements` and `snapNewElement`. If upstream reworks those two functions, re-apply the size offset (the smaller of the alignment and size offsets wins per axis) and rebuild the size lines from the predicted box. Also the straight-line guides for arrows and lines: the `AxisSnapLine` type, `snapLinearPointer` and `getAxisSnapLines`.
- `packages/excalidraw/renderer/renderSnaps.ts`: the `"size"` and `"axis"` branches, `drawSizeSnapLine` and `drawAxisSnapLine`.
- `packages/excalidraw/components/App.tsx`: straight-line snapping. `moveLinearPoint` wraps the pointer-move calls to `LinearElementEditor.handlePointerMove` and `handlePointDragging`, `actionFinalize` gets the snapped pointer (`linearSceneCoords` on release, `snapLinearPointer` on click), and the hover code doesn't clear `snapLines` while a point is dragged.
- `packages/excalidraw/actions/actionFinalize.tsx`: clears `snapLines` when a line is finished.
- `excalidraw-app/App.tsx`:
  - Excalidraw+ imports, banner, export and sidebar removed. Drop any new Excalidraw+ UI that upstream adds.
  - `SceneSwitcher`, `useDriveSync` and `scheduleDriveSync` added.
  - `applyFeatureDefaults` wraps `importFromLocalStorage()` in `initializeScene`.
  - `clearObsoleteFiles` also keeps the file IDs from inactive scenes (`getAllSceneFileIds`). Keep this if upstream changes the cleanup, or images in other scenes get deleted.
- `excalidraw-app/components/AppMainMenu.tsx`, `AppWelcomeScreen.tsx`, `AI.tsx`: Excalidraw+ links and sign-in removed.
- `excalidraw-app/index.html`: the Simple Analytics script removed, as the privacy policy says there is no analytics. Drop it again if upstream changes that block.
- `public/robots.txt`: disallows `/about/`, `/privacy/` and `/terms/`, which also carry a `noindex` meta tag.
- `excalidraw-app/data/LocalData.ts`: the `"sceneSwitch"` saving lock.
- `excalidraw-app/app_constants.ts`: the `LOCAL_STORAGE_SCENES` key.
- `CLAUDE.md`: rewritten for this fork. Keep the fork version and pick up only useful upstream additions.

After resolving, run `pnpm test:all`. The fork's tests (`multiScene`, `customizations`, `driveSync*`, `sizeSnapping`, `axisSnapping`) catch most broken re-applications.

## Deployment

A push to `custom` runs `.github/workflows/deploy-droplet.yml`: tests, then `pnpm build:app:docker`, then a force-push of the output to the `deploy` branch, then SSH to the droplet. Don't use `pnpm build` for this, because it enables tracking and Sentry reporting to Excalidraw's accounts.

The SSH key logs in as the non-root `deploy` user, which owns only `/var/www/draw` and `/opt/excalidraw-deploy.git`, and can only run `/usr/local/bin/excalidraw-deploy` (source: `scripts/droplet/excalidraw-deploy.sh`). That script checks out `deploy` into `/var/www/draw`, served at https://draw.jonaslodewegen.nl. Its git data is outside the web folder so it isn't publicly downloadable.

Changes to that script must be copied to the droplet by hand, keeping it owned by root. To run it manually, use `runuser -l deploy -c /usr/local/bin/excalidraw-deploy`, because running it as root would leave root-owned files the `deploy` user can't replace.

To roll back, revert the commit on `custom` and push.

## Architecture

### Package boundaries

- Internal packages depend on each other via `workspace:*` and resolve to their sources through the `excalidraw-source` export condition (enabled in tsconfig, Vite, Vitest and the esbuild scripts), so the dev server and tests don't need a package build. `publishConfig.exports` holds the published dist exports.
- A package can't import itself by name: use relative imports inside a package.
- Packages build with esbuild (`scripts/buildBase.js`, `scripts/buildPackage.js`). The app builds with Vite.
- `packages/common`, `packages/element` and `packages/history` may import only types from `@excalidraw/excalidraw` (enforced by `packages/eslintrc.base.json`).
- Inside `packages/excalidraw`, non-test code must import modules directly, not through the `index.tsx` barrel (enforced by ESLint).
- Don't import `jotai` directly. Use `packages/excalidraw/editor-jotai.ts` or `excalidraw-app/app-jotai.ts`.

### Editor core

`packages/excalidraw/components/App.tsx` is a very large class component that owns the `Scene`, `Store`, `History`, `Renderer` and `ActionManager`, and handles pointer and keyboard input.

- **Elements:** elements are treated as immutable except through the mutation helpers, which bump `version` and `versionNonce`; collaboration depends on these. `mutateElement` does not trigger a re-render, so use `scene.mutateElement` when the UI must update, or `newElementWith` for a copy.
- **Actions:** user commands live in `packages/excalidraw/actions/` and are registered with `register()`. An action returns an `ActionResult`, which `ActionManager` passes to `App.syncActionResult`.
- **Undo:** every `ActionResult` declares `captureUpdate`, and this decides what enters the undo stack (`CaptureUpdateAction` in `packages/history/src/captureUpdate.ts`):
  - `IMMEDIATELY`: most local updates
  - `EVENTUALLY`: steps of an async multi-step process
  - `NEVER`: remote updates and scene initialization
- **Rendering:** drawing is split across layered canvases in `components/canvases/`. `StaticCanvas` draws scene content (`renderer/staticScene.ts`), `InteractiveCanvas` draws selection and handles (`renderer/interactiveScene.ts`), and `NewElementCanvas` draws the element being created (`renderer/renderNewElementScene.ts`).
- **UI regions:** hosts add UI to the editor's corners with `<Region area="...">` and `<Region.Item>` (`components/regions/Region.tsx`). Each item declares its priority, how it collapses when space runs out, and whether it shows on mobile.

### Collaboration (app only)

`excalidraw-app/collab/Collab.tsx` and `Portal.tsx` manage the room and broadcasts. Incoming elements are merged by `reconcileElements` in `packages/excalidraw/data/reconcile.ts`. Payloads are end-to-end encrypted (`packages/excalidraw/data/encryption.ts`), and Firebase persistence is in `excalidraw-app/data/firebase.ts`. Running collaboration locally requires the separate `excalidraw-room` server.

### Tests

Vitest runs in jsdom with a mocked canvas (`setupTests.ts`). Editor tests render `<Excalidraw />` and drive it through the helpers in `packages/excalidraw/tests/helpers/` (`api.ts` for setup, `ui.ts` for input), reading state from `window.h`. `regressionTests.test.tsx` snapshots app state and render counts, so behavior changes can show up there as snapshot diffs.

## Conventions

- Math code uses the `Point` type from `packages/math/src/types.ts`, not `{ x, y }`.
- In hot paths, prefer implementations that avoid allocation, and trade RAM for fewer CPU cycles.
- Component styles are plain `.scss` files, not CSS modules.
- Translations: edit only `packages/excalidraw/locales/en.json`. Other locale files are managed through Crowdin (see `AGENTS.md`).
