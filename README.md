# Junction 2026

Construction drawing intelligence workspace. The application foundation follows LEAF's engineering workflow and Renwio's TanStack Start, Hono/tRPC and Better Auth patterns.

## License and submission

Original project material is available under the [Junction 2026 Submission Review License](LICENSE).
Contributors retain copyright in their respective contributions. Authorized Junction reviewers may
inspect, build and run it for evaluation; other reuse requires separate permission. This is a
submission-only license, not an open-source license.

Junction 2026's [published FAQ](https://2026.hackjunction.com/#faq) says submissions use MIT.
**Junction approval for an exception is required before relying on this submission-only license.**
It does not override rights already granted under accepted event or challenge terms.
See [third-party notices and unresolved permissions](THIRD_PARTY_NOTICES.md) for bundled code,
fonts and challenge data, which retain their own terms.

## Applications

- `apps/app` (`@repo/app`): TanStack Start in SPA mode, Fluid Functionalism components first with shadcn/ui fallback, Tailwind, TanStack Form, typed tRPC and Effector.
- `apps/server` (`@repo/server`): Hono on Bun, tRPC, Mongoose application users and Better Auth email/password identities backed by MongoDB.
- [`apps/inference`](apps/inference/README.md): Python processing API, CubiCasa geometry and PaddleOCR. Use `pnpm dev:inference` to run it separately.
- `packages/types` (`@repo/types`): shared Zod schemas and inferred contracts.
- `.agents`: scoped engineering patterns and review/PR skills. See [AGENTS.md](AGENTS.md).
- `research`: supplied challenge research and dataset inspection.

## Local development

Install Node 24+, pnpm 11.25.0, Bun (deployment uses 1.2.22), uv and Docker with Compose. On macOS, use Docker Desktop.

```sh
pnpm install
pnpm dev
```

Open [the dashboard](http://127.0.0.1:3000) and register a local account. Use the same host as the printed URL for authentication. No environment files are required for local detection.

- Compose starts a single-node MongoDB replica set on `127.0.0.1:27018`. Its named volume keeps local accounts, drawings and jobs separate from Atlas. It has no database password and listens only on loopback on the host.
- The [inference server](apps/inference/README.md) runs natively on port 8002. The first run downloads Python dependencies and model weights. Allow time for both workers to load.
- The API on port 3001 starts its worker after inference is ready. It processes one page at a time. Local auth and inference secrets persist in ignored `.local/` files. The launcher overrides database, auth and inference settings without editing existing environment files.
- If the server has an `OPENAI_API_KEY` in the environment or root `.env`, analysis and chat can send drawing content to OpenAI and incur charges. Use `OPENAI_API_KEY='' pnpm dev` for local detection only.

Ctrl+C stops the native processes. Run `pnpm dev:down` to stop and remove the database container while preserving its volume. Run `pnpm dev` again to restart.

### Environments

`PIRTO_ENV` selects `local`, `dev` or `prod`. Set it at dashboard build time and server startup. `pnpm dev` selects `local`. Production builds and servers running with `NODE_ENV=production` default to `prod`.

The `dev` profile is unconfigured. Selecting it fails during dashboard prerendering or server startup. Configure its [public API origin](packages/config/public.ts) and [dashboard and inference origins](packages/config/origins.ts) before deploying it. [Local ports](packages/config/local.json) are shared by Node, Vite, Bun and Python. Keep credentials in the environment.

### Authentication

`/register` creates an account and signs in, `/login` signs in, and `/` requires a server-validated session and application user. Sign-out revokes the session and clears the frontend identity/cache. Better Auth owns `betterauth-users`, `betterauth-accounts`, `betterauth-sessions` and `betterauth-verifications`. Passwords are handled by Better Auth, not application code.

Application profiles live in a separate `users` collection with independent IDs, a unique `betterAuthUserId` link, email and timestamps. Renwio-style schema/DTO modules are exposed through `db.user`; request context distinguishes identity, session and application user. Signup retains Better Auth's validation and rate limits, creates the application profile before returning success, and compensates by removing the identity if profile creation fails. Startup initializes the application user indexes. Mongoose and Better Auth share the same MongoDB client.

Email verification and password-reset email delivery are outside this PoC.

## Blueprint PoC

Create a session at `/`, upload one JPEG/PNG/PDF, review the initial analysis, then chat. The original is stored in MongoDB GridFS (`blueprints.files` / `blueprints.chunks`). Application-owned `drawings` documents hold attachment metadata, immutable analysis and up to 100 question/answer turns. Sessions are private to their application user; their URLs can be bookmarked.

Set server-only `OPENAI_API_KEY`. The model is selected in `apps/server/src/shared/config.ts` and shared by analysis and chat. Auth and file upload work without a key; analysis/chat explain the missing configuration. No OpenAI key is bundled into the app, and SDK tracing is disabled for drawing content.

Uploads are limited to 20 MB and PDFs to 10 pages. Upload atomically queues background processing in MongoDB. The existing Agenda worker schedules each blueprint page independently, so pages in one session can run concurrently within `DRAWING_PROCESSING_CONCURRENCY` (default 15 per backend instance). Closing the browser does not pause processing. Each page retains its own retries, write token and saved checkpoints; completed work survives restarts. Chat keeps its two-minute model deadline and foreground session lease. The worker uses the application database without Redis. See [durable processing](apps/server/src/services/processing/PROCESSING.md) for scheduling, recovery and provider limits.

The Agents SDK session is reconstructed from saved MongoDB question/answer turns for every request. Only initial analysis receives the blueprint. Subsequent answers use saved analysis, saved detector predictions and conversation history, identifying evidence by page and descriptive location. Missing facts trigger a structured clarification when the user can supply them. Clarification questions and user replies are saved in the conversation and rehydrated after refresh or redeployment. The assistant may calculate from explicit user-supplied inputs, labels those inputs separately, and keeps the original drawing analysis unchanged. If the task cannot be resolved, it returns cannot_determine rather than inventing an answer. This is a rough visual-analysis prototype, not a reliable quantity takeoff system. The first analysis includes classification, view-specific printed measurement references and selected object boxes. The preview overlays those boxes on images or PDF pages, filters them by kind and shows their evidence and assumptions. Recognition is labelled clear or uncertain, not presented as a probability. Boxes are approximate visual pointers, not room boundaries or scale calibration. Existing saved sessions remain readable without invented metadata. Corrections, file replacement and deletion controls are not implemented. A small analyzer function can later be replaced without changing the chat contract.

## Drawing processing backend integration

For production inference, set the server-only `INFERENCE_API_KEY` to the service's ASCII key of at least 32 characters. Local development supplies its own key. `INFERENCE_TIMEOUT_MS` defaults to 240000 and accepts 5000–240000. Without an inference key, detection reports `not_configured` and new OpenAI analyses wait for configuration. Chat remains available for already analyzed sessions.

Select a detected room and choose **Verify room** to save an account preference of **Off** (default), **Local** or **OpenAI**. Each check uses the saved page and OCR evidence without changing the layout. Local requires [the optional decision model](apps/inference/README.md#optional-local-room-verification) and never falls back to OpenAI. OpenAI receives room crops, a sheet overview, the class and associated OCR text. This setting only controls manual room checks. Automatic analysis and chat have separate cloud access.

After upload, each page's backend job saves NN detection before requesting OpenAI analysis for that page. Other pages can detect or analyze concurrently; no frontend processing loop is involved. OpenAI receives saved candidate context and is instructed to verify rather than blindly repeat predictions. The authenticated mutations `drawings.detect({ id, page })` and `drawings.analyze({ id })` enqueue work and return promptly. Completed inference and entity checkpoints are reused. Page failures retain saved results and do not block siblings; explicit retries resume incomplete work. The browser polls progress and subscribes to live chat tool activity. TLS certificate verification remains enabled; configure the public inference hostname with a valid certificate rather than an old tunnel address.

The backend normalizes image EXIF orientation and rasterizes each PDF page to PNG, respecting page rotation and limiting the longest side to 2400 pixels. The server sends the same PNG to `/v1/geometry` and `/v1/ocr` using multipart field `image` and the server-only API key. Both responses use original raster pixels. The server validates model identity and dimensions, removes duplicate and structural candidates, excludes fixtures that require verification, and associates fixtures with rooms within two pixels. OCR token centers are associated with the polygons that cover them. Detection alone does not infer physical measurements.

Each page's `inference` field references GridFS checkpoints with model version, run ID and duration. The owner can fetch `GET /api/drawings/:id/predictions/:page/geometry` or `/ocr`. Both files contain the original worker response under `prediction`. Geometry maps layout IDs to zero-based `sourceRows` in `room_instances` or the concatenated `icon_detections` and `review_icon_detections` arrays. OCR maps those IDs to token indices in `tokensByTarget`. IDs belong to one page and geometry snapshot. The initial layout remains in `layout.source.prediction` separately from editable objects.

Retries reuse completed stages for identical raster bytes. If OCR fails, geometry remains available. Run `drawings.detect({ id, page })` again to retry missing OCR from the saved raster without replacing user edits. Deploy the gateway, nginx routes and backend together. Detection uses only the geometry and OCR workers.

To draw these geometries, fetch the matching authenticated `GET /api/drawings/:id/predictions/:page/image` and use the saved page width/height. Do not overlay pixel coordinates directly on a differently oriented or sized source image. The existing OpenAI observation overlay is separate; the NN property list is exposed for frontend integration, not silently converted to OpenAI observations. Chat receives detected counts and bounded candidate metadata, attributes them as predictions and reports incomplete page coverage. Full geometries and raw responses remain in MongoDB. Detection context is capped to leave room within MongoDB’s document limit.

After all geometry pages are saved, the server renders two 1200×800 PNG session covers directly from recognized room Polygon/MultiPolygon outlines, including holes. The light cover has a pure white background; the dark cover has a pure black background. Both use stable class colors and contain no drawing raster, labels, fixtures or room fills. Multi-page plans are arranged in a grid. PNGs live in MongoDB GridFS; `drawing.covers` stores `lightFileId` and `darkFileId`. Session cards load the matching theme through the owner-authenticated `GET /api/drawings/:id/covers/:theme` route. Legacy scans without covers remain readable. Retrying detection for a completed page can create missing covers from saved geometry without calling inference again; existing covers are reused. Cover failures preserve successful detection results.

## Canvas workspace

Drawings open in a tldraw viewer on the left and the existing chat on the right,
starting at a 70/30 split. The divider supports pointer and keyboard resizing;
small screens switch between Canvas and Chat. The viewer supports dragging to pan
and gesture zoom, with an automatic initial fit and all PDF sheets side by side
on one canvas. Drawing, media insertion and editing tools are disabled.
Drag with the primary mouse button to pan, scroll/two-finger swipe to pan,
and pinch or Ctrl/Cmd+wheel to zoom. With the canvas focused, `+`/`-` zoom
and `0` fits all sheets. Canvas navigation stays available after Escape and
does not move the locked blueprint or detection geometry.

Completed detection pages display their exact normalized inference raster with
room polygons, fixture boxes and optional junction points. Small floating layer
toggles control visibility. Select an element to inspect its class, source sheet,
uncalibrated model score and pixel area. These derived overlays are read directly
from saved detection results, not copied into canvas snapshots; selection and
layer visibility do not modify the saved canvas. Source raster coordinates map
through each sheet's canvas position and scale, including multi-sheet layouts.

Canvas documents are stored separately from analysis/chat fields on the drawing
in MongoDB. Protected tRPC procedures enforce ownership and compare revisions
before saving; conflicting writes retain a local recovery draft instead of
overwriting the server. Saves debounce for one second, with a five-second flush
while changes continue. Zoom, pan, current page and divider position stay in
browser storage scoped to user and drawing. Failed saves expose retry and retain
a browser recovery copy when storage is available. Older multi-page canvas documents
are combined on opening, preserving their shapes. Undo history is not persisted.

Set `VITE_TLDRAW_LICENSE_KEY` in `apps/app/.env` for local builds or in the Railway
app service variables before a production build. This is a public SDK license
key, not an API secret; the SDK requires an appropriate license for production.
The Docker build and Railway IaC pass it through at build time. PDFs without
detections are rasterized client-side using the existing PDF.js renderer. Saved
canvas documents reference sheets rather than embedding raster bytes or expiring
blob URLs; available detection rasters are fetched through the authenticated API.

## Verification

```sh
pnpm build
pnpm check-types
pnpm lint
pnpm quality
pnpm check-infra
bun test apps/server/test/drawings.test.ts packages/types/test/analysis.test.ts
```

The project retains the TypeScript 7 compiler as `@typescript/native` and uses the TypeScript 6 compatibility API for ESLint. Generated route types are committed and regenerated by Vite. Local account lifecycle verification uses Compose MongoDB. The default Bun command runs offline. To include MongoDB integration cases with mocked OpenAI calls, start the local Compose database and run:

```sh
docker compose up -d --wait mongo
MONGODB_URI='mongodb://127.0.0.1:27018/?replicaSet=junction&directConnection=true' RUN_DRAWING_TESTS=1 bun test apps/server/test/drawings.test.ts packages/types/test/analysis.test.ts
```

The integration tests create and drop a unique `junction_poc_test_*` database. They cover upload validation/GridFS round trips, ownership, analysis gating, retries, conversation reconstruction and stale-operation fencing. Live OpenAI quality and actual deployment recovery still require a manual end-to-end check.

## Railway

For an invite-only demo, create the accounts you plan to hand out, then set
`ALLOW_SIGNUP=false` on the server service and redeploy/restart it. Better Auth
rejects new email/password registrations on the server; existing accounts can
still sign in. Signup stays enabled when the variable is omitted or set to
`true`. Use exactly `true` or `false`; other values fail startup validation.
Set it back to `true` and redeploy/restart to create more accounts.

[`.railway/railway.ts`](.railway/railway.ts) declares the app and server services with repository-root Docker builds, health checks and restart policies. It provisions no database or volume. Both services follow `master` after review/merge.

1. Link the intended Railway project/environment and enable generated public domains for both services.
2. Verify the production origins in [the shared config](packages/config/origins.ts) before deployment. Forks must replace the production domains with their own.
3. Set the server variables `MONGODB_URI`, `MONGODB_DB_NAME`, `BETTER_AUTH_SECRET` and `OPENAI_API_KEY`. `preserve()` retains these Railway-managed secrets; it does not generate them. Model selection lives in the server's source configuration.
4. Run `railway config plan`, review the result, then apply the configuration when deployment is authorized.
5. Verify the API `/health`, registration, login, authenticated refresh and logout. Rebuild the app when changing the API origin.

Atlas must allow the server's egress and the database user must have access to the selected database. Use separate secrets and databases per environment. Do not apply IaC to an unrelated existing environment: this file manages the complete two-service environment.
