import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

const workerServiceSourcePath = join(
  __dirname,
  '..',
  '..',
  'src',
  'services',
  'worker-service.ts',
);
const workerServiceSource = readFileSync(workerServiceSourcePath, 'utf-8');

describe('worker repair CLI route', () => {
  it('routes the top-level repair command in worker-service', () => {
    expect(workerServiceSource).toContain("case 'repair': {");
  });

  it('parses repair migrate scope flags from argv', () => {
    expect(workerServiceSource).toContain("const sqliteOnly = process.argv.includes('--sqlite-only');");
    expect(workerServiceSource).toContain("const chromaOnly = process.argv.includes('--chroma-only');");
  });

  it('runs the migrate repair handler', () => {
    expect(workerServiceSource).toContain('const report = await runRepairMigrate({ apply, json, sqliteOnly, chromaOnly });');
  });

  it('prints migrate text output fields', () => {
    expect(workerServiceSource).toContain('claude-mem repair migrate');
    expect(workerServiceSource).toContain('  Scope:                 ${report.scope}');
    expect(workerServiceSource).toContain('  SQLite migrated:       ${report.sqliteMigrated ? \'yes\' : \'no\'}');
    expect(workerServiceSource).toContain('  Chroma rebuilt:        ${report.chromaRebuilt ? \'yes\' : \'no\'}');
  });

  it('documents repair migrate usage for unknown subcommands', () => {
    expect(workerServiceSource).toContain('Unknown repair subcommand: ${subcommand ?? \'(none)\'}');
    expect(workerServiceSource).toContain('claude-mem repair migrate [--apply] [--sqlite-only|--chroma-only] [--json]');
  });

  it('routes the backup subcommand', () => {
    expect(workerServiceSource).toContain("case 'backup': {");
  });

  it('runs the backup repair handler', () => {
    expect(workerServiceSource).toContain('const report = await runRepairBackup({ json });');
  });

  it('prints backup text output fields', () => {
    expect(workerServiceSource).toContain('claude-mem repair backup');
    expect(workerServiceSource).toContain('  Backup path:           ${report.backupPath ?? \'(not created)\'}');
    expect(workerServiceSource).toContain('  Backup quick_check:    ${report.backupQuickCheck ?? \'(unknown)\'}');
    expect(workerServiceSource).toContain('  Created:               ${report.created ? \'yes\' : \'no\'}');
  });

  it('documents repair backup usage in unknown-subcommand error', () => {
    expect(workerServiceSource).toContain('claude-mem repair backup [--json]');
  });

  it('imports the backup runner', () => {
    expect(workerServiceSource).toContain("from './infrastructure/repair/backup.js'");
  });
});
