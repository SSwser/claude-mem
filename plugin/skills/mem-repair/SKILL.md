---
name: mem-repair
description: Orchestrate mem repair workflows for diagnosis, compaction, and migration.
---

# Mem Repair

Use this skill only as an orchestration contract. Keep execution in the runtime and reuse the existing repair CLI/runtime. Do not add new repair APIs here.

## Commands

- `/mem-repair diagnose` — read-only diagnosis only
- `/mem-repair compact` — preview by default
- `/mem-repair compact --apply` — requires explicit user confirmation before applying
- `/mem-repair migrate` — preview by default
- `/mem-repair migrate --apply` — requires explicit user confirmation before applying

## Required operator context

Before any mutating action, show the instance context to the operator:

- `CLAUDE_MEM_DATA_DIR`
- active worker state
- target worker port when available
- whether the action is preview or apply
- whether backup is expected
- short risk summary

## Concurrency policy

- `diagnose` may run while the worker is active because it is read-only.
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
