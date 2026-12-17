# Compatibility Matrix

This document defines the supported version pairings between `homehub-toolkit` and `client-hub-template`.

## Version Matrix

| `homehub-toolkit` | `client-hub-template` | Profiles Supported | Status | Notes |
| --- | --- | --- | --- | --- |
| `v0.1.2` | `v1.1.0` (`1c42839`) | `hardware`, `vm` | Supported (P1 Core) | Synced 41-key env schema (`1c42839`), real `v1.1.0` healthcheck parser, L1/L2 backup archive inspection. |
| `v0.1.0` – `v0.1.1` | `v1.1.0` | `hardware`, `vm` | Superseded | Earlier P1 releases (`v0.1.1` added `v1.1.0` disk/`detect_virt` parser support). |

## Contract Details (`v0.1.2` -> `v1.1.0` / `1c42839`)

### 1. Environment Schema (4-Tier, 41 Audited Keys)
Note: `MEALIE_DB_PASSWORD` does **not** exist in `client-hub-template` (Mealie uses `DB_ENGINE: sqlite`).

- **Required (4)**: `HUB_DOMAIN` (required for live `tailscale-serve.sh` and derived URLs), `IMMICH_DB_PASSWORD`, `PAPERLESS_DB_PASSWORD`, `PAPERLESS_SECRET_KEY`.
- **Optional (27)**:
  - Compose-defaulted (`:-`): `HUB_PROJECT_NAME`, `TZ`, `HUB_DATA_DIR` (defaults to `/srv/hub/data`), `PUID`, `PGID`, `BIND_ADDRESS`, `IMMICH_PORT`, `PAPERLESS_PORT`, `ACTUAL_PORT`, `MEALIE_PORT`, `BACKREST_PORT`, `IMMICH_DB_USERNAME`, `IMMICH_DB_DATABASE_NAME`, `PAPERLESS_DB_NAME`, `PAPERLESS_DB_USER`, `PAPERLESS_OCR_LANGUAGE`, `PAPERLESS_ADMIN_USER`, `PAPERLESS_ADMIN_MAIL`, `PAPERLESS_ADMIN_PASSWORD`, `ACTUAL_UPLOAD_FILE_SYNC_SIZE_LIMIT_MB`, `ACTUAL_UPLOAD_SYNC_ENCRYPTED_FILE_SYNC_SIZE_LIMIT_MB`, `ACTUAL_UPLOAD_FILE_SIZE_LIMIT_MB`, `MEALIE_ALLOW_SIGNUP`, `BACKREST_HOSTNAME`, `BACKREST_LOCAL_REPOS_DIR`.
  - Script-only general defaults: `HOUSEHOLD_NAME`, `DISK_USAGE_THRESHOLD`.
- **Feature-Dependent (8)** (optional integration settings):
  - Mealie AI / Gemini integration: `GEMINI_API_KEY`, `MEALIE_OPENAI_BASE_URL`, `MEALIE_OPENAI_MODEL`, `MEALIE_OPENAI_ENABLE_IMAGE_SERVICES`
  - Optional script integrations: `HEALTHCHECK_URL`, `SMART_DEVICE`, `HUB_GIT_REMOTE`, `HUB_GIT_BRANCH`
- **Derived (2)** (Compose `:?` required + derived from `HUB_DOMAIN`):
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
