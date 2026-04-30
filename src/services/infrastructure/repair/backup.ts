import { statSync } from 'fs';
import { Database } from 'bun:sqlite';
import type { RepairBackupOptions, RepairBackupReport } from './types.js';
import { diagnoseSqlite, getRepairPaths, isWorkerRunningForRepair } from './shared.js';
import { createBackup } from './compact.js';

export async function runRepairBackup(options: RepairBackupOptions): Promise<RepairBackupReport> {
  const paths = getRepairPaths();
  const workerRunning = await isWorkerRunningForRepair();
  const sqliteBefore = diagnoseSqlite(paths.dbPath, false);

  const warnings: string[] = [];
  const errors: string[] = [];

  if (!sqliteBefore.exists) {
    errors.push(`Live SQLite DB not found: ${paths.dbPath}`);
  }
  if (workerRunning) {
    warnings.push('claude-mem worker is running; this creates a recovery snapshot only and is NOT online maintenance. Stop the worker before any compact --apply or migrate --apply.');
  }
  if (sqliteBefore.exists && sqliteBefore.quickCheck && sqliteBefore.quickCheck !== 'ok') {
    warnings.push(`SQLite quick_check returned ${sqliteBefore.quickCheck}`);
  }
  if (sqliteBefore.missingTables.length > 0) {
    warnings.push(`Missing expected tables: ${sqliteBefore.missingTables.join(', ')}`);
  }

  if (errors.length > 0) {
    return {
      command: 'backup',
      dataDir: paths.dataDir,
      paths,
      workerRunning,
      sqliteBefore,
      backupPath: null,
      backupSizeBytes: null,
      backupQuickCheck: null,
      backupMethod: null,
      created: false,
      warnings,
      errors,
    };
  }

  const backupResult = createBackup(paths.dbPath, paths.backupsDir, 'backup');
  const backupPath = backupResult.path;
  const backupMethod: 'vacuum' | 'copy' = backupResult.method;
  const backupSizeBytes = statSync(backupPath).size;

  let backupQuickCheck: string | null = null;
  try {
    const verifyDb = new Database(backupPath, { readonly: true });
    try {
      backupQuickCheck = String((verifyDb.prepare('PRAGMA quick_check').get() as Record<string, unknown>)?.quick_check ?? 'unknown');
    } finally {
      verifyDb.close();
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    warnings.push(`Backup quick_check failed: ${msg}`);
    backupQuickCheck = null;
  }

  return {
    command: 'backup',
    dataDir: paths.dataDir,
    paths,
    workerRunning,
    sqliteBefore,
    backupPath,
    backupSizeBytes,
    backupQuickCheck,
    backupMethod,
    created: true,
    warnings,
    errors,
  };
}
