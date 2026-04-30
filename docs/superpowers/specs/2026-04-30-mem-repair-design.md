# mem-repair Design

**Goal:** Add a dedicated `mem-repair` skill for claude-mem that provides an explicit agent-facing entrypoint for maintenance operations while preserving the existing repair CLI/runtime as the only execution surface.

## Summary

`mem-repair` should follow the user-facing shape of `mem-search` as a first-class skill, but its execution model should remain intentionally different.

`mem-search` is a service-style capability backed by a long-running worker and HTTP APIs. `mem-repair` is a low-frequency maintenance capability with higher operational risk, explicit user intent, and stricter safety requirements. Because of that, `mem-repair` should use a thin orchestration skill layered on top of the existing repair CLI/runtime rather than introducing a new repair API surface.

## Confirmed Product Decisions

### Naming

- The skill name is `mem-repair`
- Do not expose a generic `repair` skill alias
- The naming should align with `mem-search` while remaining specific to claude-mem

### Invocation Model

- `mem-repair` is user-invoked only
- It must not be silently triggered by agents or other skills
- It must only run when the user explicitly chooses a subcommand

### Command Surface

The skill should expose these explicit entry forms:

- `/mem-repair diagnose`
- `/mem-repair backup`
- `/mem-repair compact`
- `/mem-repair migrate`

It should not accept ambiguous or overly broad entrypoints.

## Architecture

### Layering

`mem-repair` should be implemented as a thin orchestration layer.

**Skill layer responsibilities:**
- Parse the requested subcommand
- Resolve and display the target claude-mem instance context
- Explain whether the operation is read-only or mutating
- Enforce an explicit confirmation gate before any mutating action
- Invoke the existing repair CLI/runtime
- Summarize the result for agent conversation output

**Runtime layer responsibilities:**
- Execute the actual repair logic
- Preserve current preview/apply semantics
- Preserve existing safety checks around active worker state
- Preserve existing backup and exit-code behavior

This keeps repair behavior authoritative in one place and avoids semantic drift between CLI and skill execution.

### Execution Surface

`mem-repair` should continue to use the existing repair CLI/runtime rather than a new worker API.

Recommended mapping:

- `/mem-repair diagnose` → existing repair diagnose flow
- `/mem-repair compact` → preview by default; only runs apply after explicit user confirmation
- `/mem-repair migrate` → preview/readiness flow by default; only runs apply after explicit user confirmation

## Safety Model

### Read-only vs mutating operations

The design must preserve a hard distinction between safe inspection and data-changing operations.

**Read-only operations:**
- `diagnose`
- `compact` preview mode
- `migrate` preview or readiness-check mode

These may run immediately.

**Mutating operations:**
- `compact --apply`
- `migrate --apply`

These must never run without an explicit user confirmation step.

### Confirmation requirements

Before executing a mutating operation, `mem-repair` must show:

- target `CLAUDE_MEM_DATA_DIR`
- target worker/port context
- whether the worker is currently running
- whether the operation will modify persistent data
- whether a backup will be created
- what category of change will occur

Only after the user explicitly confirms should the skill invoke the apply action.

## Runtime Concurrency Policy

The first version of `mem-repair` should not position itself as an online maintenance tool.

### Allowed during active worker use

- `diagnose`
- other read-only preview/check flows

### Not supported as online maintenance

- `compact --apply`
- `migrate --apply`

If the target worker is running or the instance appears actively in use, the skill should preserve the conservative repair behavior rather than attempting opportunistic hot maintenance.

This is especially important because repair operations have a different risk profile from search operations. The design should favor refusal and clarity over convenience.

## Backup primitive

The skill exposes a dedicated `/mem-repair backup` command and the runtime exposes `npx claude-mem repair backup [--json]` as an independent primitive. Backup creates a recovery snapshot only and does not modify the live database. It may run while the worker is active, but the warning text must make clear that this is a recovery snapshot, not online maintenance, and that any mutating apply still requires the worker to be stopped.

The runtime continues to create automatic backups inside `compact --apply` and `migrate --apply`. The standalone `backup` command does not replace those automatic backups; it adds an explicit, low-risk operator action.

## Instance Visibility Requirements

Every user-facing result should clearly identify the target instance.

The summarized output should always make visible:

- target data directory
- target worker port or instance routing context
- requested operation
- whether the action was read-only or mutating
- whether a backup was created
- final outcome
- suggested next action

This requirement exists to reduce ambiguity when users work with isolated profiles, development installs, or multiple claude-mem instances.

## Manual runbook model

The skill must not auto-stop or auto-start the worker, and must not execute `compact --apply` or `migrate --apply` itself. For mutating operations, the skill emits a manual runbook covering: current state, risk summary, manual stop-worker commands, the exact execution command, success criteria, and restore steps. The operator runs the apply command manually after stopping the worker. This preserves the runtime as the single execution surface and gives the operator a complete recovery path.

## Why This Should Not Mirror mem-search Internally

`mem-search` uses worker APIs because it is a service-style capability backed by long-lived state, cached instruction content, and shared data access.

`mem-repair` should only mirror `mem-search` at the user-entry and skill-distribution layer.

It should not mirror `mem-search` by introducing a new repair service API in the first version, because:

- repair is low-frequency and explicit, not continuously queried
- repair is operationally riskier than search
- the existing repair CLI/runtime already defines the behavior that must remain authoritative
- a second execution surface would increase drift and maintenance burden

## Test Strategy

### 1. Skill entry semantics

Verify that `mem-repair` accepts only the explicit supported subcommands and rejects ambiguous entry forms.

### 2. Confirmation gate behavior

Verify that:
- read-only operations run without confirmation
- mutating operations never run without explicit user confirmation
- preview and apply semantics remain distinct

### 3. Active-worker protection

Verify that:
- read-only inspection remains available while a worker is active
- mutating operations do not silently proceed during active use
- the skill does not weaken existing runtime safeguards

### 4. Instance transparency

Verify that all user-facing outputs expose the target instance context clearly enough to prevent repairing the wrong profile by mistake.

## Risks and Mitigations

### Risk: skill convenience hides operational danger

**Mitigation:** Default to read-only behavior, require explicit confirmation for apply actions, and clearly label all mutating operations.

### Risk: users assume mem-repair supports online repair

**Mitigation:** Document that only read-only inspection is safe during active use in the first version. Do not market mutating flows as hot-safe.

### Risk: CLI and skill behavior diverge

**Mitigation:** Keep repair execution in the existing runtime and restrict the skill to orchestration, confirmation, and summarization.

### Risk: wrong-instance maintenance in multi-profile setups

**Mitigation:** Require visible instance context in every summary and before every mutating action.

## Recommended Scope

The minimal complete first implementation should include:

- a new `mem-repair` skill
- explicit subcommand-based invocation
- preview-first behavior for compact and migrate
- explicit confirmation before apply actions
- instance-context display in all outputs
- no new repair API surface
- no support claim for hot apply maintenance
- an independent `repair backup` runtime primitive plus `/mem-repair backup` skill entry
- skill emits manual runbook for apply operations rather than executing them

Anything beyond that should be treated as a later expansion, not part of the first delivery.