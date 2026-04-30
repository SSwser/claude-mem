---
name: mem-repair
description: Orchestrate mem repair workflows for diagnosis, backup, compaction, and migration. Emits a manual operator runbook for mutating actions instead of executing them.
---

# Mem Repair

Use this skill only as an orchestration contract. Keep execution in the runtime and reuse the existing repair CLI/runtime. Do not add new repair APIs here.

For mutating operations, this skill emits a manual runbook for the operator to execute. The skill itself does not run `compact --apply` or `migrate --apply` and does not stop or start the worker.

## Commands

- `/mem-repair diagnose` — read-only diagnosis only
- `/mem-repair backup` — create a recovery snapshot only (does not modify the live DB)
- `/mem-repair compact` — preview by default; for apply, emit manual runbook
- `/mem-repair compact --apply` — requires explicit user confirmation; emit manual runbook (do NOT auto-execute)
- `/mem-repair migrate` — preview by default; for apply, emit manual runbook
- `/mem-repair migrate --apply` — requires explicit user confirmation; emit manual runbook (do NOT auto-execute)

## Required operator context

Before any mutating action, show the instance context to the operator:

- `CLAUDE_MEM_DATA_DIR`
- active worker state
- target worker port when available
- DB path / backups dir
- current DB size and WAL state
- whether the action is preview or apply
- whether backup is expected
- short risk summary

## Manual runbook output

The skill returns a runbook to the operator. It does NOT execute mutating commands itself. Every runbook for a mutating action must contain these sections:

### Current state

Restate the resolved operator context (data dir, worker state, port, DB path, sizes, WAL state) so the operator can confirm they are operating on the correct instance.

### Risk summary

Explain the risk of the requested action:

- `backup`: recovery snapshot only, no live DB change. When the worker is running, the backup is a recovery snapshot only and not online maintenance.
- `compact --apply`: modifies live DB; must stop worker first
- `migrate --apply`: modifies live DB and may rebuild Chroma; must stop worker first

### Manual stop-worker steps

The skill must not auto-stop or auto-start the worker. Provide commands the operator runs manually:

- prefer `npx claude-mem stop`
- fallback `node <installed-worker-cli> stop`

### Execution commands

Show the exact command(s) the operator should run after stopping the worker:

- `npx claude-mem repair backup [--json]`
- `npx claude-mem repair compact --apply --json`
- `npx claude-mem repair migrate --apply --json [--sqlite-only|--chroma-only]`

### Success criteria

Define what success looks like in the JSON output:

- compact: `errors=[]`, `sqliteAfter.quickCheck=ok`, observe `bytesSaved`
- migrate: `sqliteMigrated`/`chromaRebuilt`/`errors`/`warnings`
- backup: `created=yes`, `backupQuickCheck=ok`, `errors=[]`

### Restore steps

If the apply fails or yields a corrupt result, provide explicit recovery steps:

- stop worker first
- `cp <backup> <dbPath>`
- `rm -f <dbPath>-wal <dbPath>-shm`
- migrate failure: also remove `chroma/` and `chroma-sync-state.json` before retrying

### Post-verify

After the operator runs the apply command, instruct them to verify and resume service:

- `npx claude-mem repair diagnose --json`
- restart the worker and re-check

## Concurrency policy

- `diagnose` may run while the worker is active because it is read-only.
- `backup` may run while the worker is active because it only creates a recovery snapshot, but warnings make clear this is not online maintenance.
- Preview flows may run while the worker is active when the runtime allows.
- Do not present `compact --apply` as hot-safe maintenance.
- Do not present `migrate --apply` as hot-safe maintenance.
- If the runtime refuses a mutating action because the worker is active, preserve that refusal.

## Operating Rules

- No `/repair` alias.
- Orchestration-only execution model.
- `diagnose` must stay read-only.
- `compact` and `migrate` must default to preview mode.
- `--apply` requires explicit user confirmation.
- Do not claim hot-safe online maintenance.
- Keep runtime behavior as the only execution surface.
- Do not modify runtime repair logic or add new API surface here.
- The skill must not auto-stop or auto-start the worker.
- The skill must not execute `compact --apply` or `migrate --apply` itself; it must emit a manual runbook for the operator.
- `backup` is a safe primitive: skill may present the command to run, but the runbook still includes restore steps.
