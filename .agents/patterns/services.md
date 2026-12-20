# Backend services

Place domain operations in `apps/server/src/services/<domain>.service.ts`. Group related files in a domain directory when needed. See the [drawing router](../../apps/server/src/trpc/routers/drawing.router.ts) and [drawing service](../../apps/server/src/services/drawings/drawing.service.ts).

- Export a single named object such as `export const $$drawingService = { get } as const`. Keep implementation functions private.
- Use one destructured object for operation inputs. Pass the caller identity, scope and cancellation signal explicitly when relevant. Keep tRPC context in the router.
- Enforce ownership in persistence queries and preserve revision checks on writes. Use the existing database facade.
- Keep worker registration and transport outside services. Compose services without circular imports or pass-through wrappers.
- Use [shared schemas](zod-schemas.md) at transport boundaries and [server error conventions](server-errors.md) for controlled failures.

Review the router and service together. The router should communicate the contract and access policy, and the operation should be callable without constructing a request context.
