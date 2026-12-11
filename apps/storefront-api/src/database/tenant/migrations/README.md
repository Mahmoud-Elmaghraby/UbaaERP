Storefront tenant migrations (Kysely), one file per change, applied in filename order to every client's schema by
`migration-runner.service.ts` and from scratch by `provisioning.service.ts` (same code path, CLAUDE.md §3).
Never edit a schema by hand; never edit a file that has already run anywhere — add a new one.
