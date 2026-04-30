import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

const npxCliSourcePath = join(
  __dirname,
  '..',
  'src',
  'npx-cli',
  'index.ts',
);
const npxCliSource = readFileSync(npxCliSourcePath, 'utf-8');

describe('NPX repair command', () => {
  it('documents repair diagnose in help output', () => {
    expect(npxCliSource).toContain("npx claude-mem repair diagnose [--deep] [--json]");
  });

  it('documents repair backup in help output', () => {
    expect(npxCliSource).toContain("npx claude-mem repair backup [--json]");
  });

  it('documents repair compact in help output', () => {
    expect(npxCliSource).toContain("npx claude-mem repair compact [--apply] [--json]");
  });

  it('documents repair migrate in help output', () => {
    expect(npxCliSource).toContain("npx claude-mem repair migrate [--apply] [--sqlite-only|--chroma-only] [--json]");
  });

  it('routes top-level repair command', () => {
    expect(npxCliSource).toContain("case 'repair':");
  });

  it('prints repair usage when no subcommand is provided', () => {
    expect(npxCliSource).toContain('npx claude-mem repair diagnose [--deep] [--json]');
    expect(npxCliSource).toContain('npx claude-mem repair compact [--apply] [--json]');
    expect(npxCliSource).toContain('npx claude-mem repair migrate [--apply] [--sqlite-only|--chroma-only] [--json]');
  });

  it('prints repair backup usage when no subcommand is provided', () => {
    expect(npxCliSource).toContain('Usage: npx claude-mem repair backup [--json]');
  });
});
