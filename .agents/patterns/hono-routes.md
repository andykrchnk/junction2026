# Hono and tRPC routes

## Rules

HTTP routes own transport, authentication and response mapping. tRPC input/output uses shared schemas. New tRPC routers live under `trpc/routers/`. Validate access and pass explicit operation inputs to [services](services.md). Keep persistence and domain calculations out of the router. Keep auth public routes separate from protected procedures.

## Example

[apps/server/src/app/hono.ts](../../apps/server/src/app/hono.ts)

## Review

Check ownership, boundary validation and consistency with the active task. Examples demonstrate the named convention, not every choice in a reference file.
