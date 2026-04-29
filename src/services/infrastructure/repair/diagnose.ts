import type { RepairDiagnoseOptions, RepairDiagnoseReport } from './types.js';
import { buildReadiness, diagnoseChroma, diagnoseSqlite, getRepairPaths, isWorkerRunningForRepair } from './shared.js';

export async function runRepairDiagnose(options: RepairDiagnoseOptions): Promise<RepairDiagnoseReport> {
  const paths = getRepairPaths();
  const workerRunning = await isWorkerRunningForRepair();
  const sqlite = diagnoseSqlite(paths.dbPath, options.deep);
  const chroma = diagnoseChroma(paths.chromaDir, paths.chromaStatePath);

  const warnings: string[] = [];
  const errors: string[] = [];

  if (!sqlite.exists) {
    errors.push(`Live SQLite DB not found: ${paths.dbPath}`);
  }
  if (sqlite.exists && sqlite.quickCheck && sqlite.quickCheck !== 'ok') {
    warnings.push(`SQLite quick_check returned ${sqlite.quickCheck}`);
  }
  if (options.deep && sqlite.integrityCheck && sqlite.integrityCheck !== 'ok') {
    warnings.push(`SQLite integrity_check returned ${sqlite.integrityCheck}`);
  }
  if (sqlite.missingTables.length > 0) {
    warnings.push(`Missing expected tables: ${sqlite.missingTables.join(', ')}`);
  }
  if (workerRunning) {
    warnings.push('claude-mem worker is currently running; mutating repair commands will be blocked.');
  }
  if (chroma.stateFileExists && !chroma.stateFileValid) {
    warnings.push(`Chroma state file is not valid JSON: ${paths.chromaStatePath}`);
  }

  return {
    command: 'diagnose',
    dataDir: paths.dataDir,
    paths,
    workerRunning,
    sqlite,
    chroma,
    readiness: buildReadiness(sqlite, workerRunning),
    warnings,
    errors,
  };
}
