import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

const skillPath = join(import.meta.dir, '../../plugin/skills/mem-repair/SKILL.md');
const workerServicePath = join(import.meta.dir, '../../plugin/scripts/worker-service.cjs');

const readSkill = () => readFileSync(skillPath, 'utf-8');
const readWorkerService = () => readFileSync(workerServicePath, 'utf-8');

const expectOutputAnchors = (content: string, anchors: string[]) => {
  for (const anchor of anchors) {
    expect(content).toContain(anchor);
  }
};

describe('mem-repair skill contract', () => {
  it('exists and declares frontmatter name mem-repair', () => {
    expect(existsSync(skillPath)).toBe(true);

    const content = readSkill();
    expect(content).toContain('name: mem-repair');
  });

  it('does not accept a /repair alias', () => {
    const content = readSkill();

    expect(content).not.toMatch(/\b\/repair\b/);
  });

  it('documents the required /mem-repair commands', () => {
    const content = readSkill();

    expect(content).toContain('/mem-repair diagnose');
    expect(content).toContain('/mem-repair compact');
    expect(content).toContain('/mem-repair migrate');
  });

  it('states the orchestration-only model and reuse of the existing repair CLI/runtime', () => {
    const content = readSkill();

    expect(content).toMatch(/orchestration-only/i);
    expect(content).toMatch(/existing repair CLI\/runtime/i);
    expect(content).toMatch(/keep execution in the runtime/i);
  });

  it('keeps diagnose explicitly read-only', () => {
    const content = readSkill();

    expect(content).toMatch(/read-only diagnosis only/i);
    expect(content).toMatch(/`diagnose` must stay read-only/i);
    expect(content).toMatch(/`diagnose` may run while the worker is active because it is read-only/i);
  });

  it('requires operator context before mutating actions', () => {
    const content = readSkill();

    expect(content).toMatch(/required operator context/i);
    expect(content).toMatch(/CLAUDE_MEM_DATA_DIR/);
    expect(content).toMatch(/active worker state/i);
    expect(content).toMatch(/target worker port when available/i);
    expect(content).toMatch(/whether the action is preview or apply/i);
    expect(content).toMatch(/whether backup is expected/i);
    expect(content).toMatch(/short risk summary/i);
  });

  it('keeps compact and migrate in preview mode by default', () => {
    const content = readSkill();

    expect(content).toMatch(/compact[^\n]*preview by default/i);
    expect(content).toMatch(/migrate[^\n]*preview by default/i);
    expect(content).toMatch(/preview flows may run while the worker is active when the runtime allows/i);
  });

  it('preserves runtime refusal for active-worker mutating actions', () => {
    const content = readSkill();

    expect(content).toMatch(/if the runtime refuses a mutating action because the worker is active, preserve that refusal/i);
  });

  it('requires explicit user confirmation for compact --apply and migrate --apply', () => {
    const content = readSkill();

    expect(content).toMatch(/compact --apply[^\n]*explicit user confirmation/i);
    expect(content).toMatch(/migrate --apply[^\n]*explicit user confirmation/i);
  });

  it('forbids describing apply flows as hot-safe maintenance', () => {
    const content = readSkill();

    expect(content).toMatch(/do not claim hot-safe online maintenance/i);
    expect(content).toMatch(/do not present `compact --apply` as hot-safe maintenance/i);
    expect(content).toMatch(/do not present `migrate --apply` as hot-safe maintenance/i);
  });

  it('keeps diagnose runtime anchors in worker-service.cjs', () => {
    const content = readWorkerService();

    expectOutputAnchors(content, [
      'dataDir',
      'Worker already running (PID alive)',
    ]);
  });

  it('keeps compact runtime anchors in worker-service.cjs', () => {
    const content = readWorkerService();

    expectOutputAnchors(content, [
      'backupPath',
      'changed',
    ]);
  });

  it('keeps migrate runtime anchors in worker-service.cjs', () => {
    const content = readWorkerService();

    expectOutputAnchors(content, [
      'scope',
      'changed',
      'backupPath:null',
    ]);
  });

  it('documents the /mem-repair backup command', () => {
    const content = readSkill();
    expect(content).toContain('/mem-repair backup');
  });

  it('emits a manual runbook for mutating actions with required anchors', () => {
    const content = readSkill();
    expect(content).toMatch(/manual runbook/i);
    expect(content).toMatch(/manual stop-worker/i);
    expect(content).toMatch(/restore steps/i);
    expect(content).toMatch(/success criteria/i);
  });

  it('forbids the skill from auto-stopping or auto-starting the worker', () => {
    const content = readSkill();
    expect(content).toMatch(/must not auto-stop or auto-start the worker/i);
  });

  it('requires explicit restore steps for cp <backup> and rm -f WAL/SHM sidecars', () => {
    const content = readSkill();
    expect(content).toContain('cp <backup>');
    expect(content).toMatch(/rm -f[^\n]*-wal[^\n]*-shm/);
  });

  it('warns that backup while worker is running is a recovery snapshot only', () => {
    const content = readSkill();
    expect(content).toMatch(/recovery snapshot only/i);
  });

  it('lists the execution commands for backup, compact --apply, and migrate --apply', () => {
    const content = readSkill();
    expect(content).toContain('npx claude-mem repair backup');
    expect(content).toContain('npx claude-mem repair compact --apply --json');
    expect(content).toContain('npx claude-mem repair migrate --apply --json');
  });
});
