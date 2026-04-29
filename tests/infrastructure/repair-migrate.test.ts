import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { Database } from 'bun:sqlite';
import { runRepairMigrate } from '../../src/services/infrastructure/repair/migrate.js';
import { ChromaSyncState } from '../../src/services/sync/ChromaSyncState.js';
import { ClaudeMemDatabase } from '../../src/services/sqlite/Database.js';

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

function createSeedDatabase(dbPath: string, options: { legacySchemaVersions?: boolean } = {}): void {
  const seed = new ClaudeMemDatabase(dbPath);
  const db = seed.db;
  const now = new Date().toISOString();
  const epoch = Date.now();

  db.run(
    `INSERT INTO sdk_sessions (content_session_id, memory_session_id, project, started_at, started_at_epoch, status)
     VALUES (?, ?, ?, ?, ?, ?)`,
    ['content-1', 'memory-1', 'project-a', now, epoch, 'active'],
  );
  db.run(
    `INSERT INTO observations (memory_session_id, project, type, text, created_at, created_at_epoch)
     VALUES (?, ?, ?, ?, ?, ?)`,
    ['memory-1', 'project-a', 'discovery', 'hello world', now, epoch],
  );
  db.run(
    `INSERT INTO user_prompts (content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
     VALUES (?, 1, ?, ?, ?)`,
    ['content-1', 'prompt text', now, epoch],
  );
  seed.close();

  if (!options.legacySchemaVersions) {
    return;
  }

  const repairDb = new Database(dbPath);
  const currentVersionRow = repairDb.prepare('SELECT MAX(version) AS version FROM schema_versions').get() as { version: number | null };
  repairDb.run('DROP TABLE schema_versions');
  repairDb.run('CREATE TABLE schema_versions (version INTEGER)');
  repairDb.run('INSERT INTO schema_versions (version) VALUES (?)', [currentVersionRow.version ?? 0]);
  repairDb.close();
}

describe('runRepairMigrate', () => {
  let tmpDataDir: string;
  let originalDataDir: string | undefined;
  let originalPort: string | undefined;

  beforeEach(() => {
    tmpDataDir = mkdtempSync(path.join(tmpdir(), 'repair-migrate-'));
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

  it('previews migrate without mutating sqlite or chroma artifacts', async () => {
    const dbPath = path.join(tmpDataDir, 'claude-mem.db');
    createSeedDatabase(dbPath, { legacySchemaVersions: true });
    mkdirSync(path.join(tmpDataDir, 'chroma'), { recursive: true });
    writeFileSync(path.join(tmpDataDir, 'chroma-sync-state.json'), '{}');

    const report = await runRepairMigrate({ apply: false, json: false, sqliteOnly: false, chromaOnly: false });

    expect(report.command).toBe('migrate');
    expect(report.apply).toBe(false);
    expect(report.changed).toBe(false);
    expect(report.scope).toBe('all');
    expect(report.backupPath).toBeNull();
    expect(report.sqliteAfter).toBeNull();
    expect(report.chromaAfter).toBeNull();
    expect(report.sqliteMigrated).toBe(false);
    expect(report.chromaWiped).toBe(false);
    expect(report.chromaRebuilt).toBe(false);
    expect(report.warnings.some((warning) => warning.includes('Preview only'))).toBe(true);
    expect(existsSync(dbPath)).toBe(true);
    expect(existsSync(path.join(tmpDataDir, 'chroma'))).toBe(true);
    expect(existsSync(path.join(tmpDataDir, 'chroma-sync-state.json'))).toBe(true);
  });

  it('rejects mutually exclusive scope flags', async () => {
    const dbPath = path.join(tmpDataDir, 'claude-mem.db');
    createSeedDatabase(dbPath, { legacySchemaVersions: true });

    const report = await runRepairMigrate({ apply: true, json: true, sqliteOnly: true, chromaOnly: true });

    expect(report.changed).toBe(false);
    expect(report.errors.some((error) => error.includes('mutually exclusive'))).toBe(true);
    expect(report.backupPath).toBeNull();
  });

  it('refuses to migrate while the worker for the same data-dir is running', async () => {
    const dbPath = path.join(tmpDataDir, 'claude-mem.db');
    createSeedDatabase(dbPath, { legacySchemaVersions: true });

    const workerPort = 38992;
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
      const report = await runRepairMigrate({ apply: true, json: false, sqliteOnly: true, chromaOnly: false });
      expect(report.changed).toBe(false);
      expect(report.errors.some((error) => error.includes('worker to be stopped'))).toBe(true);
      expect(report.backupPath).toBeNull();
    } finally {
      server.stop(true);
    }
  });

  it('runs sqlite migrations and creates a migrate backup in sqlite-only mode', async () => {
    const dbPath = path.join(tmpDataDir, 'claude-mem.db');
    createSeedDatabase(dbPath, { legacySchemaVersions: true });

    const report = await runRepairMigrate({ apply: true, json: true, sqliteOnly: true, chromaOnly: false });

    const verify = new Database(dbPath, { readonly: true });
    const schemaColumns = verify.prepare('PRAGMA table_info(schema_versions)').all() as Array<{ name: string }>;
    verify.close();

    expect(schemaColumns.map((column) => column.name)).toEqual(['id', 'version', 'applied_at']);

    expect(report.scope).toBe('sqlite-only');
    expect(report.sqliteMigrated).toBe(true);
    expect(report.chromaWiped).toBe(false);
    expect(report.chromaRebuilt).toBe(false);
    expect(report.errors).toEqual([]);
    expect(report.backupPath).toBeTruthy();
    expect(report.backupPath?.includes('pre-migrate')).toBe(true);
    expect(report.sqliteAfter?.quickCheck).toBe('ok');
    expect(existsSync(report.backupPath!)).toBe(true);
  });

  it('wipes chroma artifacts and reports rebuild failure in chroma-only mode when Chroma is unavailable', async () => {
    const dbPath = path.join(tmpDataDir, 'claude-mem.db');
    createSeedDatabase(dbPath, { legacySchemaVersions: true });
    mkdirSync(path.join(tmpDataDir, 'chroma'), { recursive: true });
    writeFileSync(path.join(tmpDataDir, 'chroma', 'collection.bin'), 'opaque');
    writeFileSync(path.join(tmpDataDir, 'chroma-sync-state.json'), '{"project-a":{"observations":1,"summaries":0,"prompts":0}}');

    const report = await runRepairMigrate({ apply: true, json: false, sqliteOnly: false, chromaOnly: true });

    expect(report.scope).toBe('chroma-only');
    expect(report.sqliteMigrated).toBe(false);
    expect(report.chromaWiped).toBe(true);
    expect(report.chromaRebuilt).toBe(false);
    expect(report.errors.some((error) => error.includes('Chroma rebuild failed'))).toBe(true);
    expect(existsSync(path.join(tmpDataDir, 'chroma'))).toBe(false);
    expect(existsSync(path.join(tmpDataDir, 'chroma-sync-state.json'))).toBe(false);
  });
});
