/**
 * Writes `fixtures/python/versions.json`, `specifiers.json` and `poetryConstraints.json`: what
 * `packaging` and `poetry-core` say of the cases in `versionCases.ts`. Nothing is asked of a
 * network: both are libraries, run with `python -I` so no folder's own modules are loaded. Run it by
 * hand when either changes, naming a Python that can import `packaging` (pip's own copy will do) and
 * one that can import `poetry.core` (the Python that Poetry runs on):
 *
 *   npx tsx extensions/python-package-manager/src/test/support/captureVersions.ts \
 *     <python-with-pip> <python-of-poetry>
 *
 * The unit tests read the files, so they need neither.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { CANDIDATES, POETRY_CONSTRAINTS, SPECIFIERS, VERSION_TEXTS } from './versionCases';

const PACKAGING = `
import json, sys
try:
    import packaging
    from packaging.version import Version, InvalidVersion
    from packaging.specifiers import SpecifierSet, InvalidSpecifier
except ImportError:
    import pip._vendor.packaging as packaging
    from pip._vendor.packaging.version import Version, InvalidVersion
    from pip._vendor.packaging.specifiers import SpecifierSet, InvalidSpecifier
cases = json.load(sys.stdin)
versions = []
for text in cases["versions"]:
    try:
        v = Version(text)
        versions.append({"text": text, "normalized": str(v), "prerelease": v.is_prerelease})
    except InvalidVersion:
        versions.append({"text": text, "invalid": True})
valid = sorted({e["normalized"] for e in versions if "normalized" in e}, key=Version)
groups = []
for n in valid:
    if groups and Version(groups[-1][0]) == Version(n):
        groups[-1].append(n)
    else:
        groups.append([n])
specifiers = []
for text in cases["specifiers"]:
    try:
        s = SpecifierSet(text)
        specifiers.append({"specifier": text, "matches": [c for c in cases["candidates"] if s.contains(c, prereleases=True)]})
    except InvalidSpecifier:
        specifiers.append({"specifier": text, "invalid": True})
json.dump({"packaging": packaging.__version__, "versions": versions, "order": groups, "candidates": cases["candidates"], "specifiers": specifiers}, sys.stdout)
`;

const POETRY = `
import json, sys
import poetry.core
from poetry.core.constraints.version import parse_constraint, Version
cases = json.load(sys.stdin)
out = []
for text in cases["constraints"]:
    try:
        c = parse_constraint(text)
        out.append({"constraint": text, "matches": [v for v in cases["candidates"] if c.allows(Version.parse(v))]})
    except Exception:
        out.append({"constraint": text, "invalid": True})
json.dump({"poetryCore": poetry.core.__version__, "candidates": cases["candidates"], "constraints": out}, sys.stdout)
`;

function ask(python: string, program: string, input: unknown): unknown {
  return JSON.parse(
    execFileSync(python, ['-I', '-c', program], {
      encoding: 'utf8',
      input: JSON.stringify(input),
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
}

function main(): void {
  const [packagingPython, poetryPython] = process.argv.slice(2);

  if (!packagingPython || !poetryPython) {
    throw new Error('Name a Python that has packaging (or pip) and the Python Poetry runs on.');
  }

  const folder = path.join(__dirname, '..', 'fixtures', 'python');
  const fromPackaging = ask(packagingPython, PACKAGING, {
    candidates: CANDIDATES,
    specifiers: SPECIFIERS,
    versions: VERSION_TEXTS,
  }) as {
    candidates: unknown;
    order: unknown;
    packaging: string;
    specifiers: unknown;
    versions: unknown;
  };
  const fromPoetry = ask(poetryPython, POETRY, {
    candidates: CANDIDATES,
    constraints: POETRY_CONSTRAINTS,
  });
  const write = (name: string, value: unknown): void => {
    writeFileSync(path.join(folder, name), `${JSON.stringify(value, undefined, 1)}\n`);
  };

  write('versions.json', {
    order: fromPackaging.order,
    packaging: fromPackaging.packaging,
    versions: fromPackaging.versions,
  });
  write('specifiers.json', {
    candidates: fromPackaging.candidates,
    packaging: fromPackaging.packaging,
    specifiers: fromPackaging.specifiers,
  });
  write('poetryConstraints.json', fromPoetry);
  console.log(`packaging ${fromPackaging.packaging}; poetry-core captured`);
}

main();
