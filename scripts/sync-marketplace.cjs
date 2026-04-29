#!/usr/bin/env node
/**
 * Protected sync-marketplace script
 *
 * Prevents accidental sync overwrite when installed plugin is on beta branch.
 * If on beta, the user should use the UI to update instead.
 */

const { execSync } = require('child_process');
const {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
} = require('fs');
const path = require('path');
const os = require('os');
const { globSync } = require('glob');

const INSTALLED_PATH = path.join(os.homedir(), '.claude', 'plugins', 'marketplaces', 'thedotmack');
const CACHE_BASE_PATH = path.join(os.homedir(), '.claude', 'plugins', 'cache', 'thedotmack', 'claude-mem');

function getCurrentBranch() {
  try {
    if (!existsSync(path.join(INSTALLED_PATH, '.git'))) {
      return null;
    }
    return execSync('git rev-parse --abbrev-ref HEAD', {
      cwd: INSTALLED_PATH,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe']
    }).trim();
  } catch {
    return null;
  }
}

function getIgnorePatterns(basePath) {
  const gitignorePath = path.join(basePath, '.gitignore');
  if (!existsSync(gitignorePath)) {
    return [];
  }

  const lines = readFileSync(gitignorePath, 'utf-8').split('\n');
  return lines
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#') && !line.startsWith('!'))
    .flatMap(pattern => {
      const normalized = pattern.replace(/\\/g, '/');
      if (normalized.endsWith('/')) {
        const withoutSlash = normalized.slice(0, -1);
        return [withoutSlash, `${withoutSlash}/**`];
      }
      return [normalized];
    });
}

function collectFiles(basePath, ignorePatterns) {
  if (!existsSync(basePath)) {
    return [];
  }

  return globSync('**/*', {
    cwd: basePath,
    dot: true,
    nodir: true,
    ignore: ignorePatterns,
    posix: true,
  }).sort();
}

function syncDirectory(sourceDir, targetDir, ignorePatterns) {
  mkdirSync(targetDir, { recursive: true });

  const sourceFiles = collectFiles(sourceDir, ignorePatterns);
  const targetFiles = collectFiles(targetDir, ignorePatterns);
  const sourceFileSet = new Set(sourceFiles);

  for (const relativePath of sourceFiles) {
    const sourcePath = path.join(sourceDir, relativePath);
    const targetPath = path.join(targetDir, relativePath);
    mkdirSync(path.dirname(targetPath), { recursive: true });
    copyFileSync(sourcePath, targetPath);
  }

  for (const relativePath of targetFiles) {
    if (sourceFileSet.has(relativePath)) {
      continue;
    }
    rmSync(path.join(targetDir, relativePath), { force: true });
  }

  removeEmptyDirectories(targetDir);
}

function removeEmptyDirectories(directory) {
  if (!existsSync(directory)) {
    return;
  }

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    if (entry.name === '.git') {
      continue;
    }

    const childPath = path.join(directory, entry.name);
    removeEmptyDirectories(childPath);

    if (readdirSync(childPath).length === 0) {
      rmSync(childPath, { recursive: true, force: true });
    }
  }
}

function readFileIfExists(filePath) {
  return existsSync(filePath) ? readFileSync(filePath, 'utf-8') : null;
}

function shouldRunInstall(targetDir, previousPackageJson, nextPackageJson) {
  if (!existsSync(path.join(targetDir, 'node_modules'))) {
    return true;
  }

  return previousPackageJson !== nextPackageJson;
}

function getPluginVersion() {
  try {
    const pluginJsonPath = path.join(__dirname, '..', 'plugin', '.claude-plugin', 'plugin.json');
    const pluginJson = JSON.parse(readFileSync(pluginJsonPath, 'utf-8'));
    return pluginJson.version;
  } catch (error) {
    console.error('\x1b[31m%s\x1b[0m', 'Failed to read plugin version:', error.message);
    process.exit(1);
  }
}

const branch = getCurrentBranch();
const isForce = process.argv.includes('--force');

if (branch && branch !== 'main' && !isForce) {
  console.log('');
  console.log('\x1b[33m%s\x1b[0m', `WARNING: Installed plugin is on beta branch: ${branch}`);
  console.log('\x1b[33m%s\x1b[0m', 'Running sync would overwrite beta code.');
  console.log('');
  console.log('Options:');
  console.log('  1. Use UI at http://localhost:37777 to update beta');
  console.log('  2. Switch to stable in UI first, then run sync');
  console.log('  3. Force sync: npm run sync-marketplace:force');
  console.log('');
  process.exit(1);
}

console.log('Syncing to marketplace...');
try {
  const rootDir = path.join(__dirname, '..');
  const rootPackageJsonPath = path.join(rootDir, 'package.json');
  const installedPackageJsonPath = path.join(INSTALLED_PATH, 'package.json');
  const nextRootPackageJson = readFileSync(rootPackageJsonPath, 'utf-8');
  const previousInstalledPackageJson = readFileIfExists(installedPackageJsonPath);
  const rootIgnorePatterns = [
    '.git',
    '.git/**',
    'bun.lock',
    'package-lock.json',
    ...getIgnorePatterns(rootDir),
  ];

  syncDirectory(rootDir, INSTALLED_PATH, rootIgnorePatterns);

  if (shouldRunInstall(INSTALLED_PATH, previousInstalledPackageJson, nextRootPackageJson)) {
    console.log('Running bun install in marketplace...');
    execSync('bun install', { cwd: INSTALLED_PATH, stdio: 'inherit' });
  } else {
    console.log('Skipping bun install in marketplace (dependencies unchanged).');
  }

  const version = getPluginVersion();
  const cacheVersionPath = path.join(CACHE_BASE_PATH, version);
  const pluginDir = path.join(rootDir, 'plugin');
  const pluginPackageJsonPath = path.join(pluginDir, 'package.json');
  const cachePackageJsonPath = path.join(cacheVersionPath, 'package.json');
  const nextPluginPackageJson = readFileSync(pluginPackageJsonPath, 'utf-8');
  const previousCachePackageJson = readFileIfExists(cachePackageJsonPath);
  const pluginIgnorePatterns = [
    '.git',
    '.git/**',
    ...getIgnorePatterns(pluginDir),
  ];

  console.log(`Syncing to cache folder (version ${version})...`);
  syncDirectory(pluginDir, cacheVersionPath, pluginIgnorePatterns);

  if (shouldRunInstall(cacheVersionPath, previousCachePackageJson, nextPluginPackageJson)) {
    console.log(`Running bun install in cache folder (version ${version})...`);
    execSync('bun install', { cwd: cacheVersionPath, stdio: 'inherit' });
  } else {
    console.log(`Skipping bun install in cache folder (version ${version}, dependencies unchanged).`);
  }

  console.log('\x1b[32m%s\x1b[0m', 'Sync complete!');

  console.log('\n🔄 Triggering worker restart...');
  const http = require('http');
  const uid = typeof process.getuid === 'function' ? process.getuid() : 77;
  const workerPort = parseInt(process.env.CLAUDE_MEM_WORKER_PORT || String(37700 + (uid % 100)), 10);
  const req = http.request({
    hostname: '127.0.0.1',
    port: workerPort,
    path: '/api/admin/restart',
    method: 'POST',
    timeout: 2000
  }, (res) => {
    if (res.statusCode === 200) {
      console.log('\x1b[32m%s\x1b[0m', '✓ Worker restart triggered');
    } else {
      console.log('\x1b[33m%s\x1b[0m', `ℹ Worker restart returned status ${res.statusCode}`);
    }
  });
  req.on('error', () => {
    console.log('\x1b[33m%s\x1b[0m', 'ℹ Worker not running, will start on next hook');
  });
  req.on('timeout', () => {
    req.destroy();
    console.log('\x1b[33m%s\x1b[0m', 'ℹ Worker restart timed out');
  });
  req.end();
} catch (error) {
  console.error('\x1b[31m%s\x1b[0m', 'Sync failed:', error.message);
  process.exit(1);
}
