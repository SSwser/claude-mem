import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { existsSync, statSync } from 'fs';
import path from 'path';
import { runRepairBackup } from '../../src/services/infrastructure/repair/backup.js';
import { createIsolatedRepairEnv } from '../helpers/repair-test-env.js';

describe('runRepairBackup', () => {
  let env: ReturnType<typeof createIsolatedRepairEnv>;

  beforeEach(() => {
    env = createIsolatedRepairEnv('repair-backup-');
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it('returns an error when the SQLite DB is missing', async () => {
    const report = await runRepairBackup({ json: false });

    expect(report.command).toBe('backup');
    expect(report.created).toBe(false);
    expect(report.backupPath).toBeNull();
    expect(report.backupSizeBytes).toBeNull();
    expect(report.backupQuickCheck).toBeNull();
    expect(report.backupMethod).toBeNull();
    expect(report.errors.some((error) => error.includes('Live SQLite DB not found'))).toBe(true);
    expect(existsSync(path.join(env.tmpDataDir, 'backups'))).toBe(false);
  });

  it('creates a backup file without modifying the live database', async () => {
    const dbPath = env.createDb({ withRows: true });
    const sizeBefore = statSync(dbPath).size;

    const report = await runRepairBackup({ json: true });

    expect(report.command).toBe('backup');
    expect(report.created).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.backupPath).toBeTruthy();
    expect(existsSync(report.backupPath!)).toBe(true);
    expect(report.backupQuickCheck).toBe('ok');
    expect(report.backupSizeBytes).toBeGreaterThan(0);
    expect(report.backupMethod === 'vacuum' || report.backupMethod === 'copy').toBe(true);
    expect(existsSync(path.join(env.tmpDataDir, 'backups'))).toBe(true);

    const sizeAfter = statSync(dbPath).size;
    expect(sizeAfter).toBe(sizeBefore);
  });

  it('succeeds while the worker is running but warns it is a recovery snapshot only', async () => {
    const dbPath = env.createDb({ withRows: true });
    const sizeBefore = statSync(dbPath).size;

    const workerPort = 38992;
    env.createWorkerRunningState(workerPort);

    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: workerPort,
      fetch() {
        return new Response('ok', { status: 200 });
      },
    });

    try {
      const report = await runRepairBackup({ json: false });
      expect(report.workerRunning).toBe(true);
      expect(report.created).toBe(true);
      expect(report.errors).toEqual([]);
      expect(
        report.warnings.some(
          (warning) =>
            warning.includes('worker is running') && warning.includes('recovery snapshot'),
        ),
      ).toBe(true);
      expect(report.backupPath).toBeTruthy();
      expect(existsSync(report.backupPath!)).toBe(true);
      expect(statSync(dbPath).size).toBe(sizeBefore);
    } finally {
      server.stop(true);
    }
  });
});
