import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { Database } from 'bun:sqlite';
import { ChromaSyncState } from '../../src/services/sync/ChromaSyncState.js';

export async function removeDirWithRetry(dirPath: string): Promise<void> {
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

export function createMinimalDatabase(dbPath: string): void {
  const db = new Database(dbPath);
  db.run('CREATE TABLE schema_versions (version INTEGER)');
  db.run('INSERT INTO schema_versions (version) VALUES (30)');
  db.run('CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, payload TEXT)');
  db.run('CREATE TABLE observations (id INTEGER PRIMARY KEY, payload TEXT)');
  db.run('CREATE TABLE session_summaries (id INTEGER PRIMARY KEY, payload TEXT)');
  db.run('CREATE TABLE user_prompts (id INTEGER PRIMARY KEY, payload TEXT)');
  db.run('CREATE TABLE pending_messages (id INTEGER PRIMARY KEY, payload TEXT)');
  db.close();
}

export interface IsolatedRepairEnv {
  tmpDataDir: string;
  createDb: (options?: { withRows?: boolean }) => string;
  createWorkerRunningState: (workerPort: number) => void;
  cleanup: () => Promise<void>;
}

export function createIsolatedRepairEnv(prefix: string = 'repair-test-'): IsolatedRepairEnv {
  const tmpDataDir = mkdtempSync(path.join(tmpdir(), prefix));
  const originalDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  const originalPort = process.env.CLAUDE_MEM_WORKER_PORT;

  process.env.CLAUDE_MEM_DATA_DIR = tmpDataDir;
  delete process.env.CLAUDE_MEM_WORKER_PORT;
  ChromaSyncState.resetCache();

  return {
    tmpDataDir,

    createDb(options: { withRows?: boolean } = {}) {
      const dbPath = path.join(tmpDataDir, 'claude-mem.db');
      if (options.withRows) {
        const db = new Database(dbPath);
        db.run('CREATE TABLE schema_versions (version INTEGER)');
        db.run('INSERT INTO schema_versions (version) VALUES (30)');
        db.run('CREATE TABLE sdk_sessions (id INTEGER PRIMARY KEY, payload TEXT)');
        db.run('CREATE TABLE observations (id INTEGER PRIMARY KEY, payload TEXT)');
        db.run('CREATE TABLE session_summaries (id INTEGER PRIMARY KEY, payload TEXT)');
        db.run('CREATE TABLE user_prompts (id INTEGER PRIMARY KEY, payload TEXT)');
        db.run('CREATE TABLE pending_messages (id INTEGER PRIMARY KEY, payload TEXT)');
        const insertObservation = db.prepare('INSERT INTO observations (payload) VALUES (?)');
        for (let i = 0; i < 200; i++) {
          insertObservation.run(`row-${i}-${'x'.repeat(200)}`);
        }
        db.close();
      } else {
        createMinimalDatabase(dbPath);
      }
      return dbPath;
    },

    createWorkerRunningState(workerPort: number) {
      writeFileSync(
        path.join(tmpDataDir, 'settings.json'),
        JSON.stringify({ CLAUDE_MEM_WORKER_PORT: String(workerPort) }),
      );
      writeFileSync(
        path.join(tmpDataDir, 'worker.pid'),
        JSON.stringify({ pid: process.pid }),
      );
    },

    async cleanup() {
      ChromaSyncState.resetCache();
      if (originalDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
      else process.env.CLAUDE_MEM_DATA_DIR = originalDataDir;
      if (originalPort === undefined) delete process.env.CLAUDE_MEM_WORKER_PORT;
      else process.env.CLAUDE_MEM_WORKER_PORT = originalPort;
      await removeDirWithRetry(tmpDataDir);
    },
  };
}
