import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).trim().split('\n');
const manifests = files
  .filter((file) => /^(packages|apps)\/[^/]+\/package\.json$/.test(file))
  .map((file) => ({
    dir: file.slice(0, -'/package.json'.length),
    ...JSON.parse(readFileSync(join(root, file), 'utf8'))
  }));
const packages = manifests.filter((manifest) => manifest.dir.startsWith('packages/'));
const byName = new Map(manifests.map((manifest) => [manifest.name, manifest]));
const header = readFileSync(join(root, 'README.md'), 'utf8').split('\n')[0];

const allowedImports: Record<string, string[]> = {
  ai: ['common', 'network'],
  analyze: ['common', 'deployment'],
  cli: ['ai', 'analyze', 'client', 'common', 'deployment', 'network', 'server'],
  client: [],
  common: [],
  deployment: ['client', 'common'],
  gemwright: ['cli'],
  idaa: ['common', 'network'],
  network: ['common'],
  server: ['common', 'deployment'],
  simulator: []
};

test('every package shares one version', () => {
  expect(new Set(manifests.map((manifest) => manifest.version)).size).toBe(1);
});

test('public packages depend only on public internal packages at their exact version', () => {
  for (const manifest of manifests.filter((manifest) => !manifest.private)) {
    for (const [name, range] of Object.entries<string>(manifest.dependencies ?? {})) {
      expect(range, `${manifest.name} -> ${name}`).not.toStartWith('workspace:');
      const internal = byName.get(name);
      if (!internal) continue;
      expect(internal.private, `${manifest.name} -> ${name}`).toBeFalsy();
      expect(range, `${manifest.name} -> ${name}`).toBe(internal.version);
    }
  }
});

test('source imports follow the downward package graph', () => {
  expect(Object.keys(allowedImports).sort()).toEqual(
    packages.map((manifest) => manifest.dir.slice('packages/'.length)).sort()
  );
  for (const file of files.filter((file) => /^packages\/[^/]+\/src\/.*\.tsx?$/.test(file))) {
    const owner = file.split('/')[1] as string;
    for (const [, target] of readFileSync(join(root, file), 'utf8').matchAll(
      /(?:from|import\()\s*['"]@gemwright\/([a-z]+)/g
    )) {
      if (target !== owner)
        expect(allowedImports[owner], `${file} imports @gemwright/${target}`).toContain(target as string);
    }
  }
});

test('the build uses one root tsconfig and no extra orchestrator', () => {
  expect(files.filter((file) => /(^|\/)tsconfig[^/]*\.json$/.test(file))).toEqual(['tsconfig.json']);
  expect(files.some((file) => /(^|\/)turbo\.json$/.test(file))).toBe(false);
});

test('the wrapper and CLI expose their bins', () => {
  expect(Object.keys(byName.get('gemwright').bin)).toEqual(['gemwright']);
  expect(Object.keys(byName.get('@gemwright/cli').bin)).toEqual(['gemwright-cli']);
});

test('package READMEs carry the root header and the MIT license', () => {
  for (const manifest of packages) {
    const path = join(root, manifest.dir, 'README.md');
    expect(existsSync(path), path).toBe(true);
    const readme = readFileSync(path, 'utf8');
    expect(readme.split('\n')[0], path).toBe(header);
    expect(readme, path).toMatch(/## License\s+MIT/);
  }
});
