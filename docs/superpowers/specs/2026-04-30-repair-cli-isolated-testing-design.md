# Repair CLI Isolated Testing Design

**Goal:** Define a layered, safe testing and verification strategy for repair CLI features that never touches real `~/.claude-mem/` data, covers both CLI contract and repair semantics, and includes a WSL development-build smoke test as a final gate.

## Approach

Two-phase verification:

1. **Phase 1 — Automated isolated tests** (CI-fast, reproducible): layered matrix of CLI contract + infrastructure semantics + minimal E2E, all backed by temporary `CLAUDE_MEM_DATA_DIR` directories.
2. **Phase 2 — WSL development-build smoke test** (manual or semi-automated): install the dev build in a real WSL environment with an isolated profile, exercise the full CLI → Bun → worker → SQLite chain, confirm no integration gaps.

Automation passes first, then WSL validates the real install path.

## Isolation Model

### Directory Layout

Every test creates a temporary data directory:

```
TempDir (os.tmpdir() + mkdtemp)
├── claude-mem.db              ← test fixture database
├── settings.json              ← fixed port + test config
├── worker.pid                 ← faked when testing worker-running guard
├── backups/                   ← repair compact backup output
└── chroma/                    ← faked when testing migrate chroma rebuild
```

### Environment Variable Isolation

`beforeEach` / `afterEach` save and restore:

| Variable | Setup | Teardown |
|----------|-------|----------|
| `CLAUDE_MEM_DATA_DIR` | Set to temp directory | Restore original (or delete) |
| `CLAUDE_MEM_WORKER_PORT` | Delete (use default or settings.json value) | Restore original (or delete) |
| `ChromaSyncState` cache | `resetCache()` | `resetCache()` |

### Safety Guarantees

1. **Never touches `~/.claude-mem/`**: `CLAUDE_MEM_DATA_DIR` redirect is the sole data path entry point.
2. **No port collisions**: tests use high temporary ports (38xxx), original port env vars are restored.
3. **Temp directory cleanup**: `afterEach` uses retry deletion (existing `removeDirWithRetry`) to handle Windows EBUSY.
4. **Process isolation**: faked worker pid uses `process.pid` (points to self), real HTTP servers are stopped in `finally`.

## Fixture Types

| Fixture | Purpose | Construction |
|---------|---------|--------------|
| **Minimal database** | Happy path: schema v30 + N observations | `createMinimalDatabase()` (existing) |
| **Empty database** | Boundary: 0 rows compact/migrate | `new Database(dbPath)` + CREATE TABLE only |
| **Corrupted database** | Error path: missing/wrong schema version | Manual INSERT of old version number |
| **Worker-running state** | Safety gate: faked pid + real HTTP server | `writeFileSync(worker.pid)` + `Bun.serve()` (existing) |

## Test Layers

### Layer 1: CLI Contract Tests

Verify the user-facing contract of the CLI entry points.

**Scope:**
- Argument parsing and routing (`repair`, `repair diagnose`, `repair compact`, `repair migrate`)
- Help text content and format
- `--apply` safety gate: preview-only is default, `--apply` required for mutation
- `--json` flag produces valid JSON with required fields
- `--deep`, `--sqlite-only`, `--chroma-only` flag handling
- Error exit codes for unknown subcommands and missing arguments
- Usage messages on invalid input

**Test approach:**
- Source-level string/content assertions for help text and routing (existing pattern in `npx-repair-command.test.ts` and `worker-repair-cli.test.ts`)
- Process spawn tests for exit codes and stdout/stderr when needed

### Layer 2: Infrastructure Semantics Tests

Verify repair behavior against real (temporary) databases.

**Scope:**
- `diagnose`: returns correct schema version, table counts, and health status
- `compact --apply`: creates backup, reduces database size, preserves row count, integrity check passes
- `compact` (preview): no backup, no mutation, warnings include "Preview only"
- `migrate --apply`: updates schema, rebuilds Chroma state
- `migrate` (preview): no mutation
- Worker-running guard: all mutating operations refuse when a worker is detected on the data directory
- Error handling on corrupted/empty databases

**Test approach:**
- Direct function calls (`runRepairDiagnose`, `runRepairCompact`, `runRepairMigrate`)
- Temporary `CLAUDE_MEM_DATA_DIR` with fixture databases
- Assert on returned report objects (fields, `changed`, `errors`, `warnings`, `backupPath`)
- Assert on filesystem side effects (backup exists, db intact, `.pre-compact-replaced` cleaned up)

### Layer 3: Minimal E2E Smoke Tests

Verify the full CLI → Bun → worker → SQLite chain doesn't break.

**Scope:**
- `npx claude-mem repair diagnose` completes with exit code 0
- `npx claude-mem repair compact` (preview) completes with exit code 0
- `npx claude-mem repair compact --apply` completes and produces backup

**Test approach:**
- Spawn the real CLI process in an isolated data directory
- Capture exit code and stdout
- Keep count low (3-5 tests max) — these are integration wiring checks, not behavior tests

## WSL Development-Build Smoke Test

### Why WSL Specifically

WSL has an independent home directory (`/home/<user>`), independent `~/.claude/`, and independent `~/.claude-mem/`. The Windows-side `sync-marketplace` only copies to the Windows `~/.claude/plugins/marketplaces/thedotmack/` — it cannot reach WSL's filesystem. So the entire build → install → test cycle must run **inside WSL**.

This is precisely what makes it valuable: it validates the real user install path on a fresh Linux environment, catching path-resolution, spawn, dependency, and file-locking issues that Windows-only testing cannot.

### Step 1: Prepare WSL Environment

One-time setup (skip if already done):

```bash
# In WSL (Ubuntu)
sudo apt update && sudo apt install -y nodejs npm

# Install Bun
curl -fsSL https://bun.sh/install | bash
source ~/.bashrc

# Verify
node --version && bun --version
```

### Step 2: Access the Source Repository

Two options:

**Option A: Clone directly inside WSL (recommended)**
```bash
# In WSL
git clone <repo-url> ~/claude-mem
cd ~/claude-mem
git checkout feat/repair-cli
```

**Option B: Access the Windows-side worktree via /mnt/c**
```bash
# In WSL — works but slower I/O due to 9p filesystem translation
cd /mnt/c/Users/admin/.config/superpowers/worktrees/claude-mem/repair-dev-install
```

Option A is preferred because:
- `npm install` and `bun install` are significantly faster on the native Linux filesystem
- File watching (used by worker) works reliably
- Avoids Windows/Linux line-ending and permission issues during build

### Step 3: Build and Install the Dev Package

```bash
# In WSL, inside the repo directory
npm install                       # Install build dependencies
npm run build                     # Compile hooks + sync plugin manifests
npm run sync-marketplace          # Copy built plugin to ~/.claude/plugins/marketplaces/thedotmack/
                                  # This also runs bun install in the marketplace dir
                                  # and triggers a worker restart

# Verify installation succeeded
npx claude-mem version
npx claude-mem status
```

**What `sync-marketplace` does in WSL:**
1. Copies repo root → `~/.claude/plugins/marketplaces/thedotmack/` (respecting .gitignore)
2. Runs `bun install` in the marketplace directory
3. Copies `plugin/` → `~/.claude/plugins/cache/thedotmack/claude-mem/<version>/`
4. Runs `bun install` in the cache directory
5. Sends POST to `http://127.0.0.1:<port>/api/admin/restart` (worker may not be running yet — that's fine)

**Alternative: Use `npm run build-and-sync`** which chains `build → sync-marketplace → worker:restart`. This is the standard dev workflow but may fail on the restart step if no worker is running yet — that's expected and harmless.

### Step 4: Create an Isolated Profile for Smoke Testing

```bash
# In WSL — create a dedicated smoke-test profile
export CLAUDE_MEM_DATA_DIR="$HOME/.claude-mem-smoke-test"
export CLAUDE_MEM_WORKER_PORT=38999

# Verify the data dir is isolated (must NOT be ~/.claude-mem)
echo "Data dir: $CLAUDE_MEM_DATA_DIR"
# Expected: /home/<you>/.claude-mem-smoke-test
```

### Step 5: Run the Automated Smoke Script

Save as `scripts/wsl-repair-smoke.sh` in the repo:

```bash
#!/bin/bash
set -euo pipefail

# Required env vars — abort if not set
: "${CLAUDE_MEM_DATA_DIR:?CLAUDE_MEM_DATA_DIR is not set}"
: "${CLAUDE_MEM_WORKER_PORT:?CLAUDE_MEM_WORKER_PORT is not set}"

echo "=== Smoke test with CLAUDE_MEM_DATA_DIR=$CLAUDE_MEM_DATA_DIR ==="
echo "=== Port: $CLAUDE_MEM_WORKER_PORT ==="

echo ""
echo "=== 1. diagnose (read-only, no data needed) ==="
npx claude-mem repair diagnose --json

echo ""
echo "=== 2. compact (preview) ==="
npx claude-mem repair compact

echo ""
echo "=== 3. compact --apply ==="
npx claude-mem repair compact --apply --json

echo ""
echo "=== 4. migrate (preview) ==="
npx claude-mem repair migrate

echo ""
echo "=== 5. migrate --apply ==="
npx claude-mem repair migrate --apply --json

echo ""
echo "=== 6. worker-running guard ==="
npx claude-mem start
sleep 2
npx claude-mem repair compact --apply 2>&1 && {
  echo "FAIL: compact --apply should have been refused while worker is running"
  npx claude-mem stop
  exit 1
} || echo "(expected: compact refused while worker is running)"
npx claude-mem stop

echo ""
echo "=== All smoke tests passed ==="
```

Run it:

```bash
chmod +x scripts/wsl-repair-smoke.sh
./scripts/wsl-repair-smoke.sh
```

### Step 6: Manual UX Verification

After the smoke script passes, manually verify the user experience:

1. **Output readability**: Run each subcommand without `--json` and confirm text output is clear, aligned, and actionable
2. **Error messages**: Try invalid inputs (e.g. `npx claude-mem repair bogus`, `npx claude-mem repair`) and confirm error messages guide the user
3. **Confirmation flow**: Run a mutating command without `--apply` and confirm the "Preview only" warning is prominent
4. **Help text**: Run `npx claude-mem --help` and `npx claude-mem repair` (no subcommand) — confirm usage is accurate
5. **Worker interaction**: Start the worker, attempt a repair, confirm the refusal message names the data directory and port so the user knows what to stop

### Step 7: Cleanup

```bash
# Remove the isolated data directory
rm -rf "$CLAUDE_MEM_DATA_DIR"
unset CLAUDE_MEM_DATA_DIR CLAUDE_MEM_WORKER_PORT
```

### What WSL Smoke Testing Catches

- Install-path resolution under Linux (`homedir()` returns `/home/<user>`, not `/mnt/c/...`)
- Bun spawn and stdio inheritance in a non-Windows environment
- Plugin directory structure after `sync-marketplace` on Linux
- Worker startup/shutdown and port binding under Linux
- Real SQLite file locking semantics (fcntl vs LockFileEx)
- npm/Bun dependency installation on Linux
- `settings.json` and `worker.pid` path resolution in `$CLAUDE_MEM_DATA_DIR`

### Full WSL Verification Flow Summary

```
1. Prepare WSL (one-time)     →  Node.js + Bun installed
2. Clone repo in WSL          →  ~/claude-mem on native Linux FS
3. Build & install            →  npm run build-and-sync
4. Set isolated profile       →  CLAUDE_MEM_DATA_DIR + CLAUDE_MEM_WORKER_PORT
5. Run smoke script           →  Automated repair subcommand verification
6. Manual UX walk-through     →  Readability, error messages, help text, confirmation flow
7. Cleanup                    →  rm -rf isolated data dir, unset env vars
```

## Shared Test Utilities

To avoid duplicating temp directory and fixture setup across test files, extract a shared module:

```typescript
// tests/helpers/repair-test-env.ts

export function createIsolatedRepairEnv() {
  // mkdtemp, env save, ChromaSyncState.resetCache
  // Returns { tmpDataDir, createDb, createWorkerRunningState, cleanup }
}
```

This replaces the per-test `beforeEach`/`afterEach` boilerplate with a single reusable helper.

## Verification Checklist

Before merging any repair CLI feature:

- [ ] All Layer 1 (CLI contract) tests pass
- [ ] All Layer 2 (infrastructure semantics) tests pass
- [ ] All Layer 3 (E2E smoke) tests pass
- [ ] WSL smoke test completes without error
- [ ] No test touches `~/.claude-mem/` (verify by checking `CLAUDE_MEM_DATA_DIR` in every test)
- [ ] Worker-running guard is tested for every mutating subcommand
- [ ] Backup creation and cleanup verified for compact --apply
- [ ] Preview-only mode verified: no filesystem mutations, no backup directory
