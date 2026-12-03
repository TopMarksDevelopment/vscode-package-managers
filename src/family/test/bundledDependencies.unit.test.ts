import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';

const ROOT = path.join(__dirname, '..', '..', '..');

/** Every non-test source file the extensions are built from, as Rollup reaches it. */
function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const location = path.join(directory, entry.name);

    return entry.isDirectory()
      ? entry.name === 'test' || entry.name === 'node_modules'
        ? []
        : sources(location)
      : entry.name.endsWith('.ts')
        ? [location]
        : [];
  });
}

/** The packages a file imports, by name: `semver`, `fast-xml-parser`, `smol-toml`, `@scope/name`. */
function importedPackages(file: string): string[] {
  return [...readFileSync(file, 'utf8').matchAll(/\bfrom\s+'([^']+)'/gu)].flatMap(
    ([, specifier]) => {
      if (
        !specifier ||
        specifier.startsWith('.') ||
        specifier.startsWith('node:') ||
        specifier === 'vscode' ||
        builtinModules.includes(specifier)
      ) {
        return [];
      }

      const parts = specifier.split('/');

      return [specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier)];
    },
  );
}

describe('the packages the extensions bundle', () => {
  it('are dependencies, so the audit of what ships covers them', () => {
    // Rollup bundles every package the extension imports into `out/extension.js` or `media/main.js`,
    // whichever list it is in. CI audits `--omit=dev`, so a bundled package listed under
    // devDependencies is shipped and never audited.
    const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const roots = [
      path.join(ROOT, 'src', 'family'),
      ...['nuget', 'javascript', 'composer', 'cargo'].map((name) =>
        path.join(ROOT, 'extensions', `${name}-package-manager`, 'src'),
      ),
    ];
    const bundled = [
      ...new Set(roots.flatMap((root) => sources(root)).flatMap(importedPackages)),
    ].sort();

    // A guard on the guard: the scan sees the packages it should.
    assert.ok(bundled.includes('fast-xml-parser'), bundled.join(', '));
    assert.ok(bundled.includes('semver'), bundled.join(', '));
    assert.ok(bundled.includes('smol-toml'), bundled.join(', '));

    for (const name of bundled) {
      assert.ok(name in manifest.dependencies, `${name} is bundled but is not a dependency`);
    }
  });
});
