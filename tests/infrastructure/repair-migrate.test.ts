import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import path from 'path';
import { Database } from 'bun:sqlite';
import { runRepairMigrate } from '../../src/services/infrastructure/repair/migrate.js';
import { ChromaSyncState } from '../../src/services/sync/ChromaSyncState.js';
import { ClaudeMemDatabase } from '../../src/services/sqlite/Database.js';
import { createIsolatedRepairEnv } from '../helpers/repair-test-env.js';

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
  let env: ReturnType<typeof createIsolatedRepairEnv>;

  beforeEach(() => {
    env = createIsolatedRepairEnv('repair-migrate-');
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it('previews migrate without mutating sqlite or chroma artifacts', async () => {
    const dbPath = path.join(env.tmpDataDir, 'claude-mem.db');
    createSeedDatabase(dbPath, { legacySchemaVersions: true });
    mkdirSync(path.join(env.tmpDataDir, 'chroma'), { recursive: true });
    writeFileSync(path.join(env.tmpDataDir, 'chroma-sync-state.json'), '{}');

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
    expect(existsSync(path.join(env.tmpDataDir, 'chroma'))).toBe(true);
    expect(existsSync(path.join(env.tmpDataDir, 'chroma-sync-state.json'))).toBe(true);
  });

  it('rejects mutually exclusive scope flags', async () => {
    const dbPath = path.join(env.tmpDataDir, 'claude-mem.db');
    createSeedDatabase(dbPath, { legacySchemaVersions: true });

    const report = await runRepairMigrate({ apply: true, json: true, sqliteOnly: true, chromaOnly: true });

    expect(report.changed).toBe(false);
    expect(report.errors.some((error) => error.includes('mutually exclusive'))).toBe(true);
    expect(report.backupPath).toBeNull();
  });

  it('refuses to migrate while the worker for the same data-dir is running', async () => {
    const dbPath = path.join(env.tmpDataDir, 'claude-mem.db');
    createSeedDatabase(dbPath, { legacySchemaVersions: true });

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
      const report = await runRepairMigrate({ apply: true, json: false, sqliteOnly: true, chromaOnly: false });
      expect(report.changed).toBe(false);
      expect(report.errors.some((error) => error.includes('worker to be stopped'))).toBe(true);
      expect(report.backupPath).toBeNull();
    } finally {
      server.stop(true);
    }
  });

  it('runs sqlite migrations and creates a migrate backup in sqlite-only mode', async () => {
    const dbPath = path.join(env.tmpDataDir, 'claude-mem.db');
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
    const dbPath = path.join(env.tmpDataDir, 'claude-mem.db');
    createSeedDatabase(dbPath, { legacySchemaVersions: true });
    mkdirSync(path.join(env.tmpDataDir, 'chroma'), { recursive: true });
    writeFileSync(path.join(env.tmpDataDir, 'chroma', 'collection.bin'), 'opaque');
    writeFileSync(path.join(env.tmpDataDir, 'chroma-sync-state.json'), '{"project-a":{"observations":1,"summaries":0,"prompts":0}}');

    const report = await runRepairMigrate({ apply: true, json: false, sqliteOnly: false, chromaOnly: true });

    expect(report.scope).toBe('chroma-only');
    expect(report.sqliteMigrated).toBe(false);
    expect(report.chromaWiped).toBe(true);
    expect(report.chromaRebuilt).toBe(false);
    expect(report.errors.some((error) => error.includes('Chroma rebuild failed'))).toBe(true);
    expect(existsSync(path.join(env.tmpDataDir, 'chroma'))).toBe(false);
    expect(existsSync(path.join(env.tmpDataDir, 'chroma-sync-state.json'))).toBe(false);
  });
});
