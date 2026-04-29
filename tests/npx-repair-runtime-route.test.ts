import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

const runtimeSourcePath = join(
  __dirname,
  '..',
  'src',
  'npx-cli',
  'commands',
  'runtime.ts',
);
const runtimeSource = readFileSync(runtimeSourcePath, 'utf-8');

describe('NPX repair runtime route', () => {
  it('exports a repair runtime command helper', () => {
    expect(runtimeSource).toContain('export function runRepairCommand');
  });

  it('delegates repair commands to worker-service.cjs', () => {
    expect(runtimeSource).toContain("spawnBunWorkerCommand('repair', extraArgs)");
  });

  it('supports forwarding repair subcommand arguments unchanged', () => {
    expect(runtimeSource).toContain("runRepairCommand(extraArgs: string[] = [])");
  });
});
