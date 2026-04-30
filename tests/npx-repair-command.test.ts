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
  it('documents a dedicated Repair Commands help section', () => {
    expect(npxCliSource).toContain("${pc.bold('Repair Commands')}");
    expect(npxCliSource).toContain('maintenance operations; apply modes may require the worker to be stopped');
  });

  it('keeps repair commands out of the Runtime Commands listing block', () => {
    expect(npxCliSource).toContain("${pc.bold('Runtime Commands')}");
    expect(npxCliSource).toContain("${pc.bold('Repair Commands')}");
  });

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

  it('prints a dedicated repair usage summary when no subcommand is provided', () => {
    expect(npxCliSource).toContain('claude-mem repair — maintenance and recovery tools');
    expect(npxCliSource).toContain('Commands:');
    expect(npxCliSource).toContain('Notes:');
    expect(npxCliSource).toContain('diagnose is read-only');
    expect(npxCliSource).toContain('compact and migrate default to preview mode');
    expect(npxCliSource).toContain('apply modes may require the worker to be stopped');
    expect(npxCliSource).toContain('npx claude-mem repair diagnose [--deep] [--json]');
    expect(npxCliSource).toContain('npx claude-mem repair compact [--apply] [--json]');
    expect(npxCliSource).toContain('npx claude-mem repair migrate [--apply] [--sqlite-only|--chroma-only] [--json]');
  });

  it('prints repair backup usage when no subcommand is provided', () => {
    expect(npxCliSource).toContain('Usage: npx claude-mem repair backup [--json]');
  });
});
