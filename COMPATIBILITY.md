# Compatibility Matrix

This document defines the supported version pairings between `homehub-toolkit` and `client-hub-template`.

## Version Matrix

| `homehub-toolkit` | `client-hub-template` | Profiles Supported | Status | Notes |
| --- | --- | --- | --- | --- |
| `v0.1.0` | `v1.1.0` | `hardware`, `vm` | Supported (P1 Core) | Preflight, dry-run diagnostics, and L1/L2 backup archive inspection. |

## Contract Details (`v0.1.0` -> `v1.1.0`)

### 1. Environment Schema (4-Tier)
- **Required**: `HUB_DOMAIN`, `TZ`, `IMMICH_DB_PASSWORD`, `PAPERLESS_DB_PASSWORD`, `PAPERLESS_SECRET_KEY`, `PAPERLESS_ADMIN_PASSWORD`, `MEALIE_DB_PASSWORD`.
- **Optional**: `HUB_DATA_DIR` (defaults to `/srv/hub/data`), `TAILSCALE_AUTHKEY`, `BACKUP_RETENTION_DAYS`, `SMTP_ENABLED`, `OFFSITE_BACKUP_ENABLED`, `CLOUDFLARE_TUNNEL_ENABLED`, `NOTIFY_EMAIL`, `SENTRY_DSN`.
- **Feature-Dependent**:
  - `SMTP_ENABLED=true`: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`
  - `OFFSITE_BACKUP_ENABLED=true`: `RESTIC_REPOSITORY`, `RESTIC_PASSWORD`
  - `CLOUDFLARE_TUNNEL_ENABLED=true`: `CLOUDFLARE_TUNNEL_TOKEN`
- **Derived**:
  - `PAPERLESS_URL`: must derive from `HUB_DOMAIN` on port `:8443` (`https://<HUB_DOMAIN>:8443`)
  - `MEALIE_BASE_URL`: must derive from `HUB_DOMAIN` on port `:9443` (`https://<HUB_DOMAIN>:9443`)

### 2. Storage & Profile Expectations
- Dump directory: `${HUB_DATA_DIR:-/srv/hub/data}/db-dumps` (or explicit `--data-dir` override) must exist and have non-root writable ownership.
- VM profile (`--vm` / `profile: "vm"`): requires `compose.vm.yaml` in the template root and invokes `scripts/healthcheck.sh --dry-run --skip-smart`.
- Hardware profile (default): invokes `scripts/healthcheck.sh --dry-run`.

### 3. Diagnostics Output Parser
- `packages/core/src/health-parser.ts` is intentionally decoupled from subprocess execution so its line patterns can be verified directly against the exact `client-hub-template` `v1.1.0` `scripts/healthcheck.sh` output once tested against the live tag or on `clienthub-test`.
- Raw subprocess output is never persisted or returned by the CLI, API, or SQLite run log.

### 4. Backup Inspector Scope
- **Level 1**: Presence, non-zero size, and freshness of latest `immich-postgres-*.sql.gz` and `paperless-db-*.sql.gz`.
- **Level 2**: Archive integrity via `gzip -t` with bounded timeout.
- **Explicit Limitation**: Levels 1 & 2 validate archive existence and gzip integrity ONLY. They do **not** prove SQL validity or application-level recovery (Levels 3–4 are planned future work).

### 5. Security & Bind Policy
- The Fastify server is hard-bound to loopback (`127.0.0.1`, default port `4310`, `TOOLKIT_PORT` override only; non-loopback host overrides are not permitted).
- Secret values and raw subprocess output are never logged, printed, returned in API responses, or stored in SQLite.
