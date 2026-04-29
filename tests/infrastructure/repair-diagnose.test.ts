import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'fs';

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
import { tmpdir } from 'os';
import path from 'path';
import { Database } from 'bun:sqlite';
import { runRepairDiagnose } from '../../src/services/infrastructure/repair/diagnose.js';
import { ChromaSyncState } from '../../src/services/sync/ChromaSyncState.js';

function createMinimalDatabase(dbPath: string): void {
  const db = new Database(dbPath);
  db.run('CREATE TABLE schema_versions (version INTEGER)');
  db.run('INSERT INTO schema_versions (version) VALUES (30)');
  db.run('CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY)');
  db.run('CREATE TABLE observations (id INTEGER PRIMARY KEY)');
  db.run('CREATE TABLE session_summaries (id INTEGER PRIMARY KEY)');
  db.run('CREATE TABLE user_prompts (id INTEGER PRIMARY KEY)');
  db.run('CREATE TABLE pending_messages (id INTEGER PRIMARY KEY)');
  db.close();
}

describe('runRepairDiagnose', () => {
  let tmpDataDir: string;
  let originalDataDir: string | undefined;

  beforeEach(() => {
    tmpDataDir = mkdtempSync(path.join(tmpdir(), 'repair-diagnose-'));
    originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
    process.env.CLAUDE_MEM_DATA_DIR = tmpDataDir;
    ChromaSyncState.resetCache();
  });

  afterEach(async () => {
    ChromaSyncState.resetCache();
    if (originalDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = originalDataDir;
    await removeDirWithRetry(tmpDataDir);
  });

  it('reports missing sqlite database as an error', async () => {
    const report = await runRepairDiagnose({ deep: false, json: false });

    expect(report.command).toBe('diagnose');
    expect(report.sqlite.exists).toBe(false);
    expect(report.errors.some((error) => error.includes('Live SQLite DB not found'))).toBe(true);
    expect(report.readiness.canCompact).toBe(false);
    expect(report.readiness.canMigrate).toBe(false);
  });

  it('uses canonical data-dir for sqlite and chroma state', async () => {
    const dbPath = path.join(tmpDataDir, 'claude-mem.db');
    createMinimalDatabase(dbPath);

    mkdirSync(path.join(tmpDataDir, 'chroma'), { recursive: true });
    writeFileSync(path.join(tmpDataDir, 'chroma-sync-state.json'), '{}');

    const report = await runRepairDiagnose({ deep: true, json: true });

    expect(report.dataDir).toBe(tmpDataDir);
    expect(report.paths.dbPath).toBe(dbPath);
    expect(report.paths.chromaStatePath).toBe(path.join(tmpDataDir, 'chroma-sync-state.json'));
    expect(report.sqlite.exists).toBe(true);
    expect(report.sqlite.schemaVersion).toBe(30);
    expect(report.sqlite.missingTables).toEqual([]);
    expect(report.chroma.dirExists).toBe(true);
    expect(report.chroma.stateFileExists).toBe(true);
    expect(report.chroma.stateFileValid).toBe(true);
    expect(report.chroma.rebuildRecommended).toBe(true);
    expect(report.errors).toEqual([]);
  });

  it('flags invalid chroma state json as a warning', async () => {
    const dbPath = path.join(tmpDataDir, 'claude-mem.db');
    createMinimalDatabase(dbPath);
    writeFileSync(path.join(tmpDataDir, 'chroma-sync-state.json'), '{bad json');

    const report = await runRepairDiagnose({ deep: false, json: false });

    expect(report.chroma.stateFileExists).toBe(true);
    expect(report.chroma.stateFileValid).toBe(false);
    expect(report.warnings.some((warning) => warning.includes('Chroma state file is not valid JSON'))).toBe(true);
  });

  it('does not create chroma state as a side effect', async () => {
    const dbPath = path.join(tmpDataDir, 'claude-mem.db');
    createMinimalDatabase(dbPath);

    expect(existsSync(path.join(tmpDataDir, 'chroma-sync-state.json'))).toBe(false);
    await runRepairDiagnose({ deep: false, json: false });
    expect(existsSync(path.join(tmpDataDir, 'chroma-sync-state.json'))).toBe(false);
  });
});
