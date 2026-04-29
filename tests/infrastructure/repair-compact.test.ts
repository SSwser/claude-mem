import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { Database } from 'bun:sqlite';
import { runRepairCompact } from '../../src/services/infrastructure/repair/compact.js';
import { ChromaSyncState } from '../../src/services/sync/ChromaSyncState.js';

async function removeDirWithRetry(dirPath: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      rmSync(dirPath, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || (error as NodeJS.ErrnoException).code !== 'EBUSY' || attempt === 19) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
}

function createMinimalDatabase(dbPath: string): void {
  const db = new Database(dbPath);
  db.run('CREATE TABLE schema_versions (version INTEGER)');
  db.run('INSERT INTO schema_versions (version) VALUES (30)');
  db.run('CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, payload TEXT)');
  db.run('CREATE TABLE observations (id INTEGER PRIMARY KEY, payload TEXT)');
  db.run('CREATE TABLE session_summaries (id INTEGER PRIMARY KEY, payload TEXT)');
  db.run('CREATE TABLE user_prompts (id INTEGER PRIMARY KEY, payload TEXT)');
  db.run('CREATE TABLE pending_messages (id INTEGER PRIMARY KEY, payload TEXT)');

  const insertObservation = db.prepare('INSERT INTO observations (payload) VALUES (?)');
  for (let i = 0; i < 200; i++) {
    insertObservation.run(`row-${i}-${'x'.repeat(200)}`);
  }
  db.close();
}

describe('runRepairCompact', () => {
  let tmpDataDir: string;
  let originalDataDir: string | undefined;
  let originalPort: string | undefined;

  beforeEach(() => {
    tmpDataDir = mkdtempSync(path.join(tmpdir(), 'repair-compact-'));
    originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
    originalPort = process.env.CLAUDE_MEM_WORKER_PORT;
    process.env.CLAUDE_MEM_DATA_DIR = tmpDataDir;
    delete process.env.CLAUDE_MEM_WORKER_PORT;
    ChromaSyncState.resetCache();
  });

  afterEach(async () => {
    ChromaSyncState.resetCache();
    if (originalDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = originalDataDir;
    if (originalPort === undefined) delete process.env.CLAUDE_MEM_WORKER_PORT;
    else process.env.CLAUDE_MEM_WORKER_PORT = originalPort;
    await removeDirWithRetry(tmpDataDir);
  });

  it('previews compact without mutating the database', async () => {
    const dbPath = path.join(tmpDataDir, 'claude-mem.db');
    createMinimalDatabase(dbPath);

    const report = await runRepairCompact({ apply: false, json: false });

    expect(report.command).toBe('compact');
    expect(report.apply).toBe(false);
    expect(report.changed).toBe(false);
    expect(report.backupPath).toBeNull();
    expect(report.sqliteAfter).toBeNull();
    expect(report.errors).toEqual([]);
    expect(report.warnings.some((warning) => warning.includes('Preview only'))).toBe(true);
    expect(existsSync(path.join(tmpDataDir, 'backups'))).toBe(false);
    expect(report.sizeBeforeBytes).toBe(report.sqliteBefore.sizeBytes);
    expect(existsSync(dbPath)).toBe(true);
  });

  it('creates a backup and compacts the live database on apply', async () => {
    const dbPath = path.join(tmpDataDir, 'claude-mem.db');
    createMinimalDatabase(dbPath);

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
    const dbPath = path.join(tmpDataDir, 'claude-mem.db');
    createMinimalDatabase(dbPath);

    const workerPort = 38991;
    writeFileSync(path.join(tmpDataDir, 'settings.json'), JSON.stringify({ CLAUDE_MEM_WORKER_PORT: String(workerPort) }));
    writeFileSync(path.join(tmpDataDir, 'worker.pid'), JSON.stringify({ pid: process.pid }));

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
