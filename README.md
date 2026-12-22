# HomeHub Toolkit

Local operator CLI, loopback API, and lightweight web dashboard for inspecting and verifying `client-hub-template` deployments.

See [COMPATIBILITY.md](./COMPATIBILITY.md) for the supported `client-hub-template` version and commit contract (currently pinned to `v1.1.1` / `37a5007`).

## Safety & Scope Guardrails

- **Loopback-only binding:** `apps/server` is hard-bound to `127.0.0.1:4310` (`TOOLKIT_PORT` override only; non-loopback host overrides are not supported). Vite dev/preview servers bind strictly to `127.0.0.1` and proxy `/api` to `http://127.0.0.1:4310` with zero wildcard CORS.
- **Zero secret or raw output persistence:** Secret values and raw subprocess stdout/stderr are never printed, returned in API responses, displayed in the UI, or stored in SQLite. Env placeholders are reported by key name, line number, and tier only.
- **Honest backup validation scope:** Current backup inspection covers **Levels 1 & 2 only** (dump presence, size, freshness, and `gzip -t` integrity). It does not prove SQL validity or application-level restore recovery (`provesApplicationRecovery: false`).

## Requirements

- **Node.js `>= 22.0.0`** (uses built-in `node:sqlite` `DatabaseSync`)
- **npm** (workspaces enabled)

## Workspace Structure

```text
packages/core   (@homehub-toolkit/core)   Preflight, healthcheck parser, L1/L2 backup inspector, SQLite run log, CLI
apps/server     (@homehub-toolkit/server) Loopback Fastify API (127.0.0.1:4310)
apps/web        (@homehub-toolkit/web)    React + TypeScript + Vite local System overview UI (127.0.0.1:5173)
```

## Quick Start

Install dependencies, typecheck, build, and run tests:

```bash
npm install
npm run typecheck
npm run build
npm test
```

### Run in Single-Process Mode (Recommended for Hubs)

Builds all workspaces and serves both the built web UI (`apps/web/dist`) and API from a single process on `http://127.0.0.1:4310`:

```bash
npm run serve
```

If already built (`npm run build`), start without rebuilding:

```bash
npm start
```

When running on a remote hub, forward a single loopback port over SSH:

```bash
ssh -L 4310:127.0.0.1:4310 <user>@<hub-host>
```

Then open `http://127.0.0.1:4310` in your local browser. (`TOOLKIT_PORT` overrides the port; `TOOLKIT_WEB_DIST` optionally overrides the static UI directory; host is always hard-bound to `127.0.0.1`.)

### Run in Hot-Reload Dev Mode (Two Terminals)

Terminal 1 — start the loopback API on `127.0.0.1:4310`:

```bash
npm run dev:server
```

Terminal 2 — start the Vite UI on `127.0.0.1:5173` (proxying `/api` to `127.0.0.1:4310`):

```bash
npm run dev:web
```

Open `http://127.0.0.1:5173` locally.

### Run the CLI Directly

After `npm run build`:

```bash
# Deployment preflight (add --vm for VirtualBox / compose.vm.yaml + --skip-smart posture)
node packages/core/dist/cli.js preflight --template /srv/hub/client-hub-template [--data-dir /srv/hub/data] [--vm]

# Dry-run diagnostics
node packages/core/dist/cli.js diagnostics --template /srv/hub/client-hub-template [--vm]

# L1/L2 database backup archive inspection + read-only local/offsite coverage metadata
node packages/core/dist/cli.js backup-inspect --template /srv/hub/client-hub-template [--data-dir /srv/hub/data] [--local-repos-dir <path>] [--backrest-config <path>]

# Level 3 ephemeral SQL restore drill (isolated network-free tmpfs Postgres container)
node packages/core/dist/cli.js restore-drill --template /srv/hub/client-hub-template [--data-dir /srv/hub/data] [--timeout-ms <ms>]
```

## API Endpoints (`127.0.0.1:4310`)

- `GET /api/health` — service status, toolkit version, pinned template version, bind host, diagnostics/restore lock states, `uiServed`
- `POST /api/preflight` — template, git tag/commit, 4-tier `.env` schema, `db-dumps` ownership, and VM profile check
- `POST /api/diagnostics/run` — single-lock `scripts/healthcheck.sh --dry-run` (plus `--skip-smart` for `vm`) with normalized checks and safe numeric metrics (`containers`, `diskRoot`)
- `POST /api/backups/inspect` — L1/L2 archive inspection for latest `immich-postgres-*.sql.gz` and `paperless-db-*.sql.gz`, plus read-only local restic and Backrest offsite metadata (`remoteProbed: false`)
- `POST /api/backups/restore-drill` — single-lock Level 3 ephemeral SQL restore drill into isolated, network-free tmpfs PostgreSQL containers (`provesSqlRestore`, `provesApplicationRecovery: false`)
- `GET /api/runs` & `GET /api/runs/:id` — paginated SQLite run log (`./data/toolkit.db`)
