import { existsSync, mkdirSync, rmSync } from 'fs';
import { Database } from 'bun:sqlite';
import { ChromaSyncState } from '../../sync/ChromaSyncState.js';
import { SessionStore } from '../../sqlite/SessionStore.js';
import { MigrationRunner } from '../../sqlite/migrations/runner.js';
import type { RepairMigrateOptions, RepairMigrateReport, RepairMigrateScope } from './types.js';
import { diagnoseChroma, diagnoseSqlite, getRepairPaths, isWorkerRunningForRepair } from './shared.js';
import { createBackup } from './compact.js';

function resolveScope(options: RepairMigrateOptions): RepairMigrateScope | null {
  if (options.sqliteOnly && options.chromaOnly) {
    return null;
  }
  if (options.sqliteOnly) return 'sqlite-only';
  if (options.chromaOnly) return 'chroma-only';
  return 'all';
}

function wipeChromaArtifacts(chromaDir: string, chromaStatePath: string): boolean {
  let wiped = false;
  if (existsSync(chromaDir)) {
    rmSync(chromaDir, { recursive: true, force: true });
    wiped = true;
  }
  if (existsSync(chromaStatePath)) {
    rmSync(chromaStatePath, { force: true });
    wiped = true;
  }
  ChromaSyncState.resetCache();
  return wiped;
}

function normalizeSchemaVersionsTable(db: Database): void {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_versions'").all() as Array<{ name: string }>;
  if (tables.length === 0) {
    return;
  }

  const columns = db.prepare('PRAGMA table_info(schema_versions)').all() as Array<{ name: string }>;
  const hasId = columns.some((column) => column.name === 'id');
  const hasVersion = columns.some((column) => column.name === 'version');
  const hasAppliedAt = columns.some((column) => column.name === 'applied_at');

  if (hasId && hasVersion && hasAppliedAt) {
    return;
  }

  db.run('BEGIN IMMEDIATE');
  try {
    db.run('DROP TABLE IF EXISTS schema_versions_repair_new');
    db.run(`
      CREATE TABLE schema_versions_repair_new (
        id INTEGER PRIMARY KEY,
        version INTEGER UNIQUE NOT NULL,
        applied_at TEXT NOT NULL
      )
    `);

    if (hasVersion) {
      db.run(`
        INSERT OR IGNORE INTO schema_versions_repair_new (version, applied_at)
        SELECT version, ? FROM schema_versions
      `, [new Date().toISOString()]);
    }

    db.run('DROP TABLE schema_versions');
    db.run('ALTER TABLE schema_versions_repair_new RENAME TO schema_versions');
    db.run('COMMIT');
  } catch (error) {
    try { db.run('ROLLBACK'); } catch {}
    throw error;
  }
}

function runSqliteMigrations(dbPath: string): void {
  const db = new Database(dbPath, { create: true, readwrite: true });
  try {
    db.run('PRAGMA journal_mode = WAL');
    db.run('PRAGMA synchronous = NORMAL');
    db.run('PRAGMA foreign_keys = ON');
    db.run('PRAGMA temp_store = memory');
    db.run('PRAGMA mmap_size = 268435456');
    db.run('PRAGMA cache_size = 10000');

    normalizeSchemaVersionsTable(db);

    const migrationRunner = new MigrationRunner(db);
    migrationRunner.runAllMigrations();
    db.run('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    db.close();
  }
}

function requiresSqliteSource(scope: RepairMigrateScope): boolean {
  return scope === 'all' || scope === 'sqlite-only' || scope === 'chroma-only';
}

async function rebuildChroma(dbPath: string): Promise<void> {
  const [{ ChromaMcpManager }, { ChromaSync }] = await Promise.all([
    import('../../sync/ChromaMcpManager.js'),
    import('../../sync/ChromaSync.js'),
  ]);

  await ChromaMcpManager.reset();
  const store = new SessionStore(dbPath);
  try {
    await ChromaSync.backfillAllProjects(store);
  } finally {
    store.close();
    await ChromaMcpManager.reset();
  }
}

export async function runRepairMigrate(options: RepairMigrateOptions): Promise<RepairMigrateReport> {
  const paths = getRepairPaths();
  const workerRunning = await isWorkerRunningForRepair();
  const scope = resolveScope(options);
  const sqliteBefore = diagnoseSqlite(paths.dbPath, false);
  const chromaBefore = diagnoseChroma(paths.chromaDir, paths.chromaStatePath);

  const warnings: string[] = [];
  const errors: string[] = [];

  if (!scope) {
    errors.push('Flags --sqlite-only and --chroma-only are mutually exclusive.');
  }
  if (workerRunning) {
    errors.push('claude-mem worker is currently running; repair migrate requires the worker to be stopped.');
  }
  if (scope && requiresSqliteSource(scope) && !sqliteBefore.exists) {
    errors.push(`Live SQLite DB not found: ${paths.dbPath}`);
  }
  if (sqliteBefore.exists && sqliteBefore.quickCheck && sqliteBefore.quickCheck !== 'ok') {
    warnings.push(`SQLite quick_check returned ${sqliteBefore.quickCheck}`);
  }
  if (sqliteBefore.missingTables.length > 0) {
    warnings.push(`Missing expected tables: ${sqliteBefore.missingTables.join(', ')}`);
  }
  if (!options.apply) {
    warnings.push('Preview only: rerun with --apply to create a backup, run SQLite migrations, and rebuild Chroma state.');
  }

  if (scope === 'chroma-only' && !chromaBefore.rebuildRecommended) {
    warnings.push('Chroma artifacts are already absent; rebuild will still recreate them from SQLite when applied.');
  }

  if (errors.length > 0 || !options.apply || !scope) {
    return {
      command: 'migrate',
      dataDir: paths.dataDir,
      paths,
      apply: options.apply,
      changed: false,
      workerRunning,
      scope: scope ?? 'all',
      sqliteBefore,
      sqliteAfter: null,
      chromaBefore,
      chromaAfter: null,
      backupPath: null,
      sqliteMigrated: false,
      chromaWiped: false,
      chromaRebuilt: false,
      warnings,
      errors,
    };
  }

  const shouldMigrateSqlite = scope === 'all' || scope === 'sqlite-only';
  const shouldRebuildChroma = scope === 'all' || scope === 'chroma-only';

  if (shouldRebuildChroma && !existsSync(paths.dataDir)) {
    mkdirSync(paths.dataDir, { recursive: true });
  }

  let backupPath: string | null = null;
  let sqliteMigrated = false;
  let chromaWiped = false;
  let chromaRebuilt = false;

  if (shouldMigrateSqlite) {
    backupPath = createBackup(paths.dbPath, paths.backupsDir, 'migrate').path;
    runSqliteMigrations(paths.dbPath);
    sqliteMigrated = true;
  }

  if (shouldRebuildChroma) {
    chromaWiped = wipeChromaArtifacts(paths.chromaDir, paths.chromaStatePath);
    try {
      await rebuildChroma(paths.dbPath);
      chromaRebuilt = true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`Chroma rebuild failed: ${message}`);
      if (sqliteMigrated) {
        warnings.push('SQLite migrations completed, but Chroma rebuild failed. Rerun repair migrate after fixing Chroma.');
      }
    }
  }

  const sqliteAfter = shouldMigrateSqlite ? diagnoseSqlite(paths.dbPath, false) : sqliteBefore;
  const chromaAfter = diagnoseChroma(paths.chromaDir, paths.chromaStatePath);

  if (shouldMigrateSqlite && sqliteAfter.quickCheck !== 'ok') {
    errors.push(`Migrated SQLite quick_check returned ${sqliteAfter.quickCheck ?? 'unknown'}`);
  }

  return {
    command: 'migrate',
    dataDir: paths.dataDir,
    paths,
    apply: true,
    changed: sqliteMigrated || chromaWiped || chromaRebuilt,
    workerRunning,
    scope,
    sqliteBefore,
    sqliteAfter,
    chromaBefore,
    chromaAfter,
    backupPath,
    sqliteMigrated,
    chromaWiped,
    chromaRebuilt,
    warnings,
    errors,
  };
}
