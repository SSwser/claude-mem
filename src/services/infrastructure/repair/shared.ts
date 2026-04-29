import { existsSync, statSync, readFileSync } from 'fs';
import path from 'path';
import { Database } from 'bun:sqlite';
import { resolveDataDir } from '../../../shared/paths.js';
import { isPortInUse } from '../HealthMonitor.js';
import type { RepairChromaReport, RepairReadiness, RepairResolvedPaths, RepairSqliteReport } from './types.js';

const DEFAULT_WORKER_PORT = 37700 + ((process.getuid?.() ?? 77) % 100);

function buildDbPath(dataDir: string): string {
  return path.join(dataDir, 'claude-mem.db');
}

function buildBackupsDir(dataDir: string): string {
  return path.join(dataDir, 'backups');
}

function buildChromaDir(dataDir: string): string {
  return path.join(dataDir, 'chroma');
}

function buildChromaStatePath(dataDir: string): string {
  return path.join(dataDir, 'chroma-sync-state.json');
}

function buildLogsDir(dataDir: string): string {
  return path.join(dataDir, 'logs');
}

function buildVectorDbDir(dataDir: string): string {
  return path.join(dataDir, 'vector-db');
}

function buildArchivesDir(dataDir: string): string {
  return path.join(dataDir, 'archives');
}

function buildModesDir(dataDir: string): string {
  return path.join(dataDir, 'modes');
}

function buildObserverSessionsDir(dataDir: string): string {
  return path.join(dataDir, 'observer-sessions');
}

function buildSettingsPath(dataDir: string): string {
  return path.join(dataDir, 'settings.json');
}

function buildTrashDir(dataDir: string): string {
  return path.join(dataDir, 'trash');
}

function buildWorkerPidPath(dataDir: string): string {
  return path.join(dataDir, 'worker.pid');
}

function buildResolvedPaths(dataDir: string): RepairResolvedPaths {
  return {
    dataDir,
    dbPath: buildDbPath(dataDir),
    backupsDir: buildBackupsDir(dataDir),
    chromaDir: buildChromaDir(dataDir),
    chromaStatePath: buildChromaStatePath(dataDir),
  };
}

function fileSizeOrNull(filePath: string): number | null {
  if (!existsSync(filePath)) return null;
  return statSync(filePath).size;
}

function readRepairPidFile(dataDir: string): { pid: number } | null {
  const pidPath = buildWorkerPidPath(dataDir);
  if (!existsSync(pidPath)) return null;

  try {
    const parsed = JSON.parse(readFileSync(pidPath, 'utf8')) as Record<string, unknown>;
    return typeof parsed.pid === 'number' && Number.isFinite(parsed.pid)
      ? { pid: parsed.pid }
      : null;
  } catch {
    return null;
  }
}

export function getRepairWorkerPortForDataDir(dataDir: string): number {
  const settingsPath = buildSettingsPath(dataDir);
  if (!existsSync(settingsPath)) return DEFAULT_WORKER_PORT;

  try {
    const raw = JSON.parse(readFileSync(settingsPath, 'utf8')) as Record<string, unknown>;
    const settings = typeof raw.env === 'object' && raw.env !== null
      ? raw.env as Record<string, unknown>
      : raw;
    const portValue = settings.CLAUDE_MEM_WORKER_PORT;
    const parsed = typeof portValue === 'string'
      ? parseInt(portValue, 10)
      : typeof portValue === 'number'
        ? portValue
        : NaN;
    return Number.isFinite(parsed) && parsed >= 1024 && parsed <= 65535
      ? parsed
      : DEFAULT_WORKER_PORT;
  } catch {
    return DEFAULT_WORKER_PORT;
  }
}

export async function isWorkerRunningForDataDir(dataDir: string): Promise<boolean> {
  const pidInfo = readRepairPidFile(dataDir);
  if (!pidInfo) return false;
  return isPortInUse(getRepairWorkerPortForDataDir(dataDir));
}

export const repairPathBuilders = {
  buildArchivesDir,
  buildBackupsDir,
  buildChromaDir,
  buildChromaStatePath,
  buildDbPath,
  buildLogsDir,
  buildModesDir,
  buildObserverSessionsDir,
  buildSettingsPath,
  buildTrashDir,
  buildVectorDbDir,
  buildWorkerPidPath,
};

export function getCurrentRepairDataDir(): string {
  return resolveDataDir();
}

export function getCurrentRepairPaths(): RepairResolvedPaths {
  return buildResolvedPaths(getCurrentRepairDataDir());
}

export function getRepairPathsForDataDir(dataDir: string): RepairResolvedPaths {
  return buildResolvedPaths(dataDir);
}

export function getRepairPaths(): RepairResolvedPaths {
  return getCurrentRepairPaths();
}

export async function isWorkerRunningForRepair(): Promise<boolean> {
  return isWorkerRunningForDataDir(getCurrentRepairDataDir());
}

export const REQUIRED_TABLES = [
  'sdk_sessions',
  'observations',
  'session_summaries',
  'user_prompts',
  'pending_messages',
] as const;

export function diagnoseSqlite(dbPath: string, deep: boolean): RepairSqliteReport {
  const walPath = `${dbPath}-wal`;
  const shmPath = `${dbPath}-shm`;

  const report: RepairSqliteReport = {
    exists: existsSync(dbPath),
    sizeBytes: fileSizeOrNull(dbPath),
    walExists: existsSync(walPath),
    walSizeBytes: fileSizeOrNull(walPath),
    shmExists: existsSync(shmPath),
    shmSizeBytes: fileSizeOrNull(shmPath),
    quickCheck: null,
    integrityCheck: null,
    journalMode: null,
    schemaVersion: null,
    tables: [],
    missingTables: [...REQUIRED_TABLES],
  };

  if (!report.exists) {
    return report;
  }

  const db = new Database(dbPath, { readonly: true });
  try {
    report.quickCheck = String((db.prepare('PRAGMA quick_check').get() as Record<string, unknown>)?.quick_check ?? 'unknown');
    report.journalMode = String((db.prepare('PRAGMA journal_mode').get() as Record<string, unknown>)?.journal_mode ?? 'unknown');

    if (deep) {
      report.integrityCheck = String((db.prepare('PRAGMA integrity_check').get() as Record<string, unknown>)?.integrity_check ?? 'unknown');
    }

    const tableRows = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>;
    report.tables = tableRows.map((row) => row.name);
    report.missingTables = REQUIRED_TABLES.filter((table) => !report.tables.includes(table));

    if (report.tables.includes('schema_versions')) {
      const versionRow = db.prepare('SELECT MAX(version) AS version FROM schema_versions').get() as { version: number | null } | undefined;
      report.schemaVersion = versionRow?.version ?? null;
    }
  } finally {
    db.close();
  }

  return report;
}

export function diagnoseChroma(chromaDir: string, chromaStatePath: string): RepairChromaReport {
  const dirExists = existsSync(chromaDir);
  const stateFileExists = existsSync(chromaStatePath);
  let stateFileValid = false;

  if (stateFileExists) {
    try {
      JSON.parse(readFileSync(chromaStatePath, 'utf8'));
      stateFileValid = true;
    } catch {
      stateFileValid = false;
    }
  }

  return {
    dirExists,
    stateFileExists,
    stateFileValid,
    rebuildRecommended: dirExists || stateFileExists,
  };
}

export function buildReadiness(sqlite: RepairSqliteReport, workerRunning: boolean): RepairReadiness {
  const dbHealthy = sqlite.exists && sqlite.quickCheck === 'ok' && sqlite.missingTables.length === 0;
  return {
    canCompact: dbHealthy && !workerRunning,
    canMigrate: sqlite.exists && !workerRunning,
  };
}
