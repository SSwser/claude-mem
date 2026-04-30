import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'fs';
import path from 'path';
import { Database } from 'bun:sqlite';
import type { RepairCompactOptions, RepairCompactReport } from './types.js';
import { diagnoseSqlite, getRepairPaths, isWorkerRunningForRepair } from './shared.js';

function timestampForFilename(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function ensureBackupsDir(backupsDir: string): void {
  mkdirSync(backupsDir, { recursive: true });
}

function escapeSqliteString(value: string): string {
  return value.replace(/'/g, "''");
}

function copyWalSidecars(dbPath: string, destinationBasePath: string): void {
  const walPath = `${dbPath}-wal`;
  const shmPath = `${dbPath}-shm`;
  if (existsSync(walPath)) copyFileSync(walPath, `${destinationBasePath}-wal`);
  if (existsSync(shmPath)) copyFileSync(shmPath, `${destinationBasePath}-shm`);
}

function removeWalSidecars(dbPath: string): void {
  rmSync(`${dbPath}-wal`, { force: true });
  rmSync(`${dbPath}-shm`, { force: true });
}

export interface CreateBackupResult {
  path: string;
  method: 'vacuum' | 'copy';
}

export function createBackup(dbPath: string, backupsDir: string, operation: string = 'compact'): CreateBackupResult {
  ensureBackupsDir(backupsDir);
  const backupPath = path.join(backupsDir, `claude-mem-pre-${operation}-${timestampForFilename()}.db`);

  const backupDb = new Database(dbPath, { readonly: true });
  let vacuumFailed = false;
  try {
    backupDb.run(`VACUUM INTO '${escapeSqliteString(backupPath)}'`);
  } catch {
    vacuumFailed = true;
  } finally {
    backupDb.close();
  }

  if (!vacuumFailed) {
    return { path: backupPath, method: 'vacuum' };
  }

  copyFileSync(dbPath, backupPath);
  copyWalSidecars(dbPath, backupPath);
  return { path: backupPath, method: 'copy' };
}

async function renameWithRetry(sourcePath: string, destinationPath: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      renameSync(sourcePath, destinationPath);
      return;
    } catch (error) {
      const code = error instanceof Error && 'code' in error
        ? (error as NodeJS.ErrnoException).code
        : undefined;
      if (code !== 'EBUSY' || attempt === 19) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
}

async function waitForSidecarsToSettle(dbPath: string): Promise<void> {
  const walPath = `${dbPath}-wal`;
  const shmPath = `${dbPath}-shm`;
  for (let attempt = 0; attempt < 20; attempt++) {
    if (!existsSync(walPath) && !existsSync(shmPath)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
  }
}

async function compactDatabase(dbPath: string, compactedPath: string): Promise<void> {
  const db = new Database(dbPath);
  try {
    db.run('PRAGMA wal_checkpoint(TRUNCATE)');
    db.run(`VACUUM INTO '${escapeSqliteString(compactedPath)}'`);
  } finally {
    db.close();
  }
  await waitForSidecarsToSettle(dbPath);
}

async function replaceDatabaseWithCompactedCopy(dbPath: string, compactedPath: string): Promise<void> {
  const replacedOriginalPath = `${dbPath}.pre-compact-replaced`;
  rmSync(replacedOriginalPath, { force: true });
  await renameWithRetry(dbPath, replacedOriginalPath);
  try {
    await renameWithRetry(compactedPath, dbPath);
    removeWalSidecars(dbPath);
    rmSync(replacedOriginalPath, { force: true });
  } catch (error) {
    if (existsSync(replacedOriginalPath) && !existsSync(dbPath)) {
      await renameWithRetry(replacedOriginalPath, dbPath);
    }
    throw error;
  }
}

export async function runRepairCompact(options: RepairCompactOptions): Promise<RepairCompactReport> {
  const paths = getRepairPaths();
  const workerRunning = await isWorkerRunningForRepair();
  const sqliteBefore = diagnoseSqlite(paths.dbPath, false);

  const warnings: string[] = [];
  const errors: string[] = [];

  if (!sqliteBefore.exists) {
    errors.push(`Live SQLite DB not found: ${paths.dbPath}`);
  }
  if (workerRunning) {
    errors.push('claude-mem worker is currently running; repair compact requires the worker to be stopped.');
  }
  if (sqliteBefore.exists && sqliteBefore.quickCheck && sqliteBefore.quickCheck !== 'ok') {
    warnings.push(`SQLite quick_check returned ${sqliteBefore.quickCheck}`);
  }
  if (sqliteBefore.missingTables.length > 0) {
    warnings.push(`Missing expected tables: ${sqliteBefore.missingTables.join(', ')}`);
  }
  if (!options.apply) {
    warnings.push('Preview only: rerun with --apply to create a backup and compact the live SQLite database.');
  }

  const sizeBeforeBytes = sqliteBefore.sizeBytes;

  if (errors.length > 0 || !options.apply) {
    return {
      command: 'compact',
      dataDir: paths.dataDir,
      paths,
      apply: options.apply,
      changed: false,
      workerRunning,
      sqliteBefore,
      sqliteAfter: null,
      backupPath: null,
      compactedPath: null,
      sizeBeforeBytes,
      sizeAfterBytes: null,
      bytesSaved: null,
      warnings,
      errors,
    };
  }

  const backupPath = createBackup(paths.dbPath, paths.backupsDir).path;
  const compactedPath = path.join(paths.backupsDir, `claude-mem-compacted-${timestampForFilename()}.db`);

  try {
    await compactDatabase(paths.dbPath, compactedPath);
    await replaceDatabaseWithCompactedCopy(paths.dbPath, compactedPath);
  } finally {
    rmSync(compactedPath, { force: true });
  }

  const sqliteAfter = diagnoseSqlite(paths.dbPath, false);
  const sizeAfterBytes = sqliteAfter.sizeBytes;
  const bytesSaved = sizeBeforeBytes !== null && sizeAfterBytes !== null
    ? sizeBeforeBytes - sizeAfterBytes
    : null;

  if (sqliteAfter.quickCheck !== 'ok') {
    errors.push(`Compacted SQLite quick_check returned ${sqliteAfter.quickCheck ?? 'unknown'}`);
  }

  return {
    command: 'compact',
    dataDir: paths.dataDir,
    paths,
    apply: true,
    changed: errors.length === 0,
    workerRunning,
    sqliteBefore,
    sqliteAfter,
    backupPath,
    compactedPath: null,
    sizeBeforeBytes,
    sizeAfterBytes,
    bytesSaved,
    warnings,
    errors,
  };
}
