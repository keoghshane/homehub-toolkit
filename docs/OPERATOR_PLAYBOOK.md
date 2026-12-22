# HomeHub Toolkit — Operator Playbook

This playbook defines the **3-lane operating model** for `homehub-toolkit` (`v0.2.0`), separating routine operational health checks from private household data workflows.

---

## Lane 1: Default Web Console (`127.0.0.1:4310` over SSH Tunnel)

**Purpose:** Read-only deployment verification, monitoring, and backup/recovery assurance. Zero client API keys, bank tokens, or private files enter the browser.

### Guardrails (On by Default)
- Server hard-binds to `127.0.0.1:4310` (`TOOLKIT_PORT` override only; no non-loopback host override, no wildcard CORS).
- Leave both opt-in env flags **unset** (default off):
  - `TOOLKIT_ENABLE_OPERATOR_API_CALLS` (unset → `POST /api/tools/immich/status` and `POST /api/tools/mealie/preload` return `403 OPERATOR_API_CALLS_DISABLED`).
  - `TOOLKIT_ALLOW_OPERATOR_MUTATIONS` (unset → `POST /api/tools/photos/migrate` and `POST /api/tools/mealie/preload` return `403 OPERATOR_MUTATIONS_DISABLED`).

### Startup & Access
1. **On the hub (Linux SSH):**
   ```bash
   export NVM_DIR="$HOME/.nvm" && [ -s "$NVM_DIR/nvm.sh" ] && source "$NVM_DIR/nvm.sh"
   cd ~/homehub-toolkit
   npm run serve
   ```
2. **On the operator workstation:**
   ```bash
   ssh -L 4310:127.0.0.1:4310 <user>@<hub-host>
   ```
3. Open `http://127.0.0.1:4310`.

### Included Console Checks
- **Preflight (`POST /api/preflight`):** validates template path, git tag/commit (`v1.2.0` / `a9c1ba7`), 4-tier `.env` schema (keys/line numbers only, zero secret values), `db-dumps` ownership, and VM profile (`compose.vm.yaml`).
- **Diagnostics (`POST /api/diagnostics/run`):** single-lock `scripts/healthcheck.sh --dry-run` (adds `--skip-smart` for `vm`).
- **Backups L1/L2 (`POST /api/backups/inspect`):** presence, size, freshness, `gzip -t` integrity (`ARCHIVE_UNREADABLE` vs `ARCHIVE_CORRUPT`), plus read-only local restic / Backrest offsite metadata (`remoteProbed: false`).
- **Recovery Drill L3 (`POST /api/backups/restore-drill`):** single-lock ephemeral SQL restore into isolated, network-free tmpfs PostgreSQL containers (supports PG ≤ 17 and PG 18+ layouts). Note: proves SQL table restore only (`provesApplicationRecovery: false`).

---

## Lane 2: Client Self-Service (\$0)

**Purpose:** Household members onboard and manage their own private photos, budgets, and recipes **directly inside their hub apps** — the operator never receives files, bank logins, or API keys.

### Direct App Workflows
- **Immich (Photos):**
  1. Client logs directly into their own Immich account and sets up mobile auto-backup.
  2. For Google Takeout `.zip` archives, the client runs `immich-go` themselves using an API key created inside their own Immich profile (check availability with `node packages/core/dist/cli.js immich-go-check`):
     ```bash
     immich-go upload from-google-photos \
       --server <IMMICH_URL> \
       --api-key <API_KEY> \
       --dry-run /path/to/takeout-*.zip
     ```
  3. Review the dry-run output before removing `--dry-run`.
- **Actual Budget (Finances):**
  1. Client logs directly into Actual Budget and links SimpleFIN using their own SimpleFIN Bridge setup token.
  2. Optional reference blueprint: download the 15-group / 40-category JSON model from **Budget Assistant** (`GET /api/tools/budget/model` or `node packages/core/dist/cli.js budget-model`).
  3. Clients drag-and-drop bank CSV exports directly inside Actual Budget.
- **Mealie (Recipes):**
  1. Client logs directly into Mealie and imports recipes or URLs directly.
  2. Optional sample week: download the 7-day dinner starter pack JSON from **Mealie Starter** (`GET /api/tools/mealie/starter-pack` or `node packages/core/dist/cli.js mealie-pack > mealie-starter-pack.json`).

---

## Lane 3: Paid Operator-Assisted Lane

**Purpose:** Explicitly consented, temporary, hands-on migration or ledger reconciliation performed by the operator on the hub using static copies and CLI opt-in flags.

### Preconditions
- Written client consent for the specific migration/reconciliation scope.
- Never paste client API keys or tokens into the web browser.
- Always work on **static snapshot copies** — never live databases mid-write.

### 1. Actual Budget Ledger Check (Static Snapshot Only)
1. Have the client export or copy a **static snapshot** of `db.sqlite` into a temporary directory (e.g., `/tmp/client-ledger/db.sqlite`).
2. Run the read-only intelligence check:
   ```bash
   node packages/core/dist/cli.js budget-intel \
     --actual-db /tmp/client-ledger/db.sqlite \
     --overlap-days 90 \
     --dup-window-days 3
   ```
3. **Check for `-wal` warning:** if `budget_intel.wal_snapshot` warns with `LIVE_WAL_FILE_DETECTED`, stop and ask for a clean export/checkpointed copy — do not rely on a live WAL-mode file mid-write.
4. Hand off the reconciliation summary, SimpleFIN overlap duplicate candidates, and suggested rules JSON for the client to review and apply inside Actual Budget. (The toolkit never mutates `db.sqlite`.)

### 2. Photo Library Staging (`photo-scan` → `photo-migrate --operator-assisted`)
1. Always run a read-only dry-run scan first:
   ```bash
   node packages/core/dist/cli.js photo-scan --source /path/to/source-photos
   ```
2. Review media count, size, unreadable files, and SHA-256 duplicates.
3. Run the non-destructive copy **only with explicit `--operator-assisted`**:
   ```bash
   node packages/core/dist/cli.js photo-migrate \
     --source /path/to/source-photos \
     --dest /srv/hub/data/immich/import \
     --operator-assisted \
     --layout preserve
   ```
   - Source and destination paths are canonicalized with `fs.realpath`; symlink escapes and overlapping trees are rejected.
   - Files copy with `COPYFILE_EXCL` (no overwrites) and SHA-256 parity is checked; source originals are never moved or deleted.
   - Note: `mealie-preload` is **not** exposed as a CLI command; the API route `POST /api/tools/mealie/preload` requires both `TOOLKIT_ENABLE_OPERATOR_API_CALLS=1` and `TOOLKIT_ALLOW_OPERATOR_MUTATIONS=1` (returning `403` otherwise).

### 3. Mandatory Post-Session Cleanup & Key Revocation
1. **Delete temporary copies under `/tmp`:**
   ```bash
   rm -rf /tmp/client-ledger
   ```
   Confirm no exported `.sqlite`, `.sqlite-wal`, `.csv`, or photo staging leftovers remain in `/tmp` or your operator home directory.
2. **Revoke temporary API keys / tokens:**
   - Have the client delete/revoke any temporary Immich or Mealie API token created for the session inside the app's own settings.
   - Rotate or remove any temporary env override (`TOOLKIT_ENABLE_OPERATOR_API_CALLS`, `TOOLKIT_ALLOW_OPERATOR_MUTATIONS`) and restart the console in default read-only mode.
3. **Confirm toolkit run log hygiene:** `data/toolkit.db` stores only normalized operational checks — zero private filenames, merchant memos, balances, or tokens.
