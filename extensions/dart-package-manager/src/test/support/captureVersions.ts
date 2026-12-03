/**
 * Writes `fixtures/dart/versions.json`: what `pub_semver` itself says of the cases in
 * `versionCases.ts`. Run it by hand when pub_semver changes, naming the `dart` to run and a folder
 * that holds a package depending on `pub_semver` whose `pub get` has been run (its
 * `.dart_tool/package_config.json` is what lets the program import the library):
 *
 *   npx tsx extensions/dart-package-manager/src/test/support/captureVersions.ts <dart> <package>
 *
 * Nothing is asked of a network while it runs: the program is run with `--packages` from that
 * folder, offline. The unit tests read the file, so they need no Dart.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { CANDIDATES, CONSTRAINTS, VERSION_TEXTS } from './versionCases';

const PROGRAM = `
import 'dart:convert';
import 'dart:io';

import 'package:pub_semver/pub_semver.dart';

void main(List<String> arguments) {
  final cases = jsonDecode(File(arguments[0]).readAsStringSync()) as Map<String, dynamic>;
  final versions = <Map<String, Object?>>[];
  final valid = <Version>[];

  for (final text in (cases['versions'] as List).cast<String>()) {
    try {
      final version = Version.parse(text);
      valid.add(version);
      versions.add({'text': text, 'canonical': version.toString(), 'prerelease': version.isPreRelease});
    } on FormatException {
      versions.add({'text': text, 'invalid': true});
    }
  }

  valid.sort();
  final order = <List<String>>[];

  for (final version in valid) {
    if (order.isNotEmpty && Version.parse(order.last.first) == version) {
      order.last.add(version.toString());
    } else {
      order.add([version.toString()]);
    }
  }

  final candidates = (cases['candidates'] as List).cast<String>();
  final constraints = <Map<String, Object?>>[];

  for (final text in (cases['constraints'] as List).cast<String>()) {
    try {
      final constraint = VersionConstraint.parse(text);
      constraints.add({
        'constraint': text,
        'allows': [for (final c in candidates) if (constraint.allows(Version.parse(c))) c],
        'isEmpty': constraint.isEmpty,
        'isAny': constraint.isAny,
      });
    } on FormatException {
      constraints.add({'constraint': text, 'invalid': true});
    }
  }

  stdout.write(jsonEncode({
    'dart': Platform.version,
    'versions': versions,
    'order': order,
    'candidates': candidates,
    'constraints': constraints,
  }));
}
`;

function main(): void {
  const [dart, packageFolder] = process.argv.slice(2);

  if (!dart || !packageFolder) {
    throw new Error('Usage: captureVersions.ts <dart> <package folder>');
  }

  const program = path.join(packageFolder, 'bin', 'capture_versions.dart');
  const cases = path.join(packageFolder, 'cases.json');
  const lock = readFileSync(path.join(packageFolder, 'pubspec.lock'), 'utf8');
  const pubSemver = /pub_semver:[\s\S]*?version: "([^"]+)"/u.exec(lock)?.[1] ?? 'unknown';

  mkdirSync(path.dirname(program), { recursive: true });
  writeFileSync(program, PROGRAM);
  writeFileSync(
    cases,
    JSON.stringify({ candidates: CANDIDATES, constraints: CONSTRAINTS, versions: VERSION_TEXTS }),
  );

  const output = execFileSync(
    dart,
    [`--packages=${path.join(packageFolder, '.dart_tool', 'package_config.json')}`, program, cases],
    { cwd: packageFolder, encoding: 'utf8' },
  );
  const answer = JSON.parse(output) as Record<string, unknown>;

  writeFileSync(
    path.join(__dirname, '..', 'fixtures', 'dart', 'versions.json'),
    `${JSON.stringify({ pubSemver, ...answer }, undefined, 2)}\n`,
  );
}

main();
