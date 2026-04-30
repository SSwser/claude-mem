import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { existsSync } from 'fs';
import path from 'path';
import { Database } from 'bun:sqlite';
import { runRepairCompact } from '../../src/services/infrastructure/repair/compact.js';
import { createIsolatedRepairEnv } from '../helpers/repair-test-env.js';

describe('runRepairCompact', () => {
  let env: ReturnType<typeof createIsolatedRepairEnv>;

  beforeEach(() => {
    env = createIsolatedRepairEnv('repair-compact-');
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it('previews compact without mutating the database', async () => {
    const dbPath = env.createDb({ withRows: true });

    const report = await runRepairCompact({ apply: false, json: false });

    expect(report.command).toBe('compact');
    expect(report.apply).toBe(false);
    expect(report.changed).toBe(false);
    expect(report.backupPath).toBeNull();
    expect(report.sqliteAfter).toBeNull();
    expect(report.errors).toEqual([]);
    expect(report.warnings.some((warning) => warning.includes('Preview only'))).toBe(true);
    expect(existsSync(path.join(env.tmpDataDir, 'backups'))).toBe(false);
    expect(report.sizeBeforeBytes).toBe(report.sqliteBefore.sizeBytes);
    expect(existsSync(dbPath)).toBe(true);
  });

  it('creates a backup and compacts the live database on apply', async () => {
    const dbPath = env.createDb({ withRows: true });

    const report = await runRepairCompact({ apply: true, json: true });

    expect(report.apply).toBe(true);
    expect(report.changed).toBe(true);
    expect(report.backupPath).toBeTruthy();
    expect(report.sqliteAfter?.quickCheck).toBe('ok');
    expect(report.errors).toEqual([]);
    expect(existsSync(report.backupPath!)).toBe(true);
    expect(existsSync(dbPath)).toBe(true);
    expect(existsSync(`${dbPath}.pre-compact-replaced`)).toBe(false);

    const verify = new Database(dbPath, { readonly: true });
    const count = (verify.prepare('SELECT COUNT(*) AS n FROM observations').get() as { n: number }).n;
    verify.close();
    expect(count).toBe(200);
  });

  it('refuses to compact while the worker for the same data-dir is running', async () => {
    env.createDb({ withRows: true });

    const workerPort = 38991;
    env.createWorkerRunningState(workerPort);

    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: workerPort,
      fetch() {
        return new Response('ok', { status: 200 });
      },
    });

    try {
      const report = await runRepairCompact({ apply: true, json: false });
      expect(report.changed).toBe(false);
      expect(report.errors.some((error) => error.includes('worker to be stopped'))).toBe(true);
      expect(report.backupPath).toBeNull();
    } finally {
      server.stop(true);
    }
  });
});
