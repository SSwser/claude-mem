import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { existsSync, mkdirSync, writeFileSync } from 'fs';
import path from 'path';
import { runRepairDiagnose } from '../../src/services/infrastructure/repair/diagnose.js';
import { createIsolatedRepairEnv } from '../helpers/repair-test-env.js';

describe('runRepairDiagnose', () => {
  let env: ReturnType<typeof createIsolatedRepairEnv>;

  beforeEach(() => {
    env = createIsolatedRepairEnv('repair-diagnose-');
  });

  afterEach(async () => {
    await env.cleanup();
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
    const dbPath = env.createDb();

    mkdirSync(path.join(env.tmpDataDir, 'chroma'), { recursive: true });
    writeFileSync(path.join(env.tmpDataDir, 'chroma-sync-state.json'), '{}');

    const report = await runRepairDiagnose({ deep: true, json: true });

    expect(report.dataDir).toBe(env.tmpDataDir);
    expect(report.paths.dbPath).toBe(dbPath);
    expect(report.paths.chromaStatePath).toBe(path.join(env.tmpDataDir, 'chroma-sync-state.json'));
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
    env.createDb();
    writeFileSync(path.join(env.tmpDataDir, 'chroma-sync-state.json'), '{bad json');

    const report = await runRepairDiagnose({ deep: false, json: false });

    expect(report.chroma.stateFileExists).toBe(true);
    expect(report.chroma.stateFileValid).toBe(false);
    expect(report.warnings.some((warning) => warning.includes('Chroma state file is not valid JSON'))).toBe(true);
  });

  it('does not create chroma state as a side effect', async () => {
    env.createDb();

    expect(existsSync(path.join(env.tmpDataDir, 'chroma-sync-state.json'))).toBe(false);
    await runRepairDiagnose({ deep: false, json: false });
    expect(existsSync(path.join(env.tmpDataDir, 'chroma-sync-state.json'))).toBe(false);
  });
});
