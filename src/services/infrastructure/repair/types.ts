export interface RepairResolvedPaths {
  dataDir: string;
  dbPath: string;
  backupsDir: string;
  chromaDir: string;
  chromaStatePath: string;
}

export interface RepairReadiness {
  canCompact: boolean;
  canMigrate: boolean;
}

export interface RepairSqliteReport {
  exists: boolean;
  sizeBytes: number | null;
  walExists: boolean;
  walSizeBytes: number | null;
  shmExists: boolean;
  shmSizeBytes: number | null;
  quickCheck: string | null;
  integrityCheck: string | null;
  journalMode: string | null;
  schemaVersion: number | null;
  tables: string[];
  missingTables: string[];
}

export interface RepairChromaReport {
  dirExists: boolean;
  stateFileExists: boolean;
  stateFileValid: boolean;
  rebuildRecommended: boolean;
}

export interface RepairDiagnoseReport {
  command: 'diagnose';
  dataDir: string;
  paths: RepairResolvedPaths;
  workerRunning: boolean;
  sqlite: RepairSqliteReport;
  chroma: RepairChromaReport;
  readiness: RepairReadiness;
  warnings: string[];
  errors: string[];
}

export interface RepairDiagnoseOptions {
  deep: boolean;
  json: boolean;
}

export interface RepairBackupOptions {
  json: boolean;
}

export interface RepairBackupReport {
  command: 'backup';
  dataDir: string;
  paths: RepairResolvedPaths;
  workerRunning: boolean;
  sqliteBefore: RepairSqliteReport;
  backupPath: string | null;
  backupSizeBytes: number | null;
  backupQuickCheck: string | null;
  backupMethod: 'vacuum' | 'copy' | null;
  created: boolean;
  warnings: string[];
  errors: string[];
}

export interface RepairCompactOptions {
  apply: boolean;
  json: boolean;
}

export interface RepairCompactReport {
  command: 'compact';
  dataDir: string;
  paths: RepairResolvedPaths;
  apply: boolean;
  changed: boolean;
  workerRunning: boolean;
  sqliteBefore: RepairSqliteReport;
  sqliteAfter: RepairSqliteReport | null;
  backupPath: string | null;
  compactedPath: string | null;
  sizeBeforeBytes: number | null;
  sizeAfterBytes: number | null;
  bytesSaved: number | null;
  warnings: string[];
  errors: string[];
}

export type RepairMigrateScope = 'all' | 'sqlite-only' | 'chroma-only';

export interface RepairMigrateOptions {
  apply: boolean;
  json: boolean;
  sqliteOnly: boolean;
  chromaOnly: boolean;
}

export interface RepairMigrateReport {
  command: 'migrate';
  dataDir: string;
  paths: RepairResolvedPaths;
  apply: boolean;
  changed: boolean;
  workerRunning: boolean;
  scope: RepairMigrateScope;
  sqliteBefore: RepairSqliteReport;
  sqliteAfter: RepairSqliteReport | null;
  chromaBefore: RepairChromaReport;
  chromaAfter: RepairChromaReport | null;
  backupPath: string | null;
  sqliteMigrated: boolean;
  chromaWiped: boolean;
  chromaRebuilt: boolean;
  warnings: string[];
  errors: string[];
}
