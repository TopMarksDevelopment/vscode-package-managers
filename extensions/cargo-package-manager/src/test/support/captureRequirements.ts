/**
 * Writes `fixtures/cargo/requirements.json`: for each requirement, the versions of one crate that
 * real Cargo says it matches, asked offline of a directory source (see `realCargo.ts`). Run it by
 * hand when Cargo changes, with `npx tsx extensions/cargo-package-manager/src/test/support/captureRequirements.ts`;
 * the unit test reads the file, so it needs no Cargo.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { READABLE, UNREADABLE, VERSIONS } from './requirementCases';
import { cargoVersion, matchesAccordingToCargo } from './realCargo';

const POOL = 8;

async function main(): Promise<void> {
  const cargo = await cargoVersion();

  if (!cargo) {
    throw new Error('There is no Cargo to ask.');
  }

  const requirements = [...READABLE, ...UNREADABLE];
  const cases: { matches?: string[]; invalid?: true; requirement: string }[] = [];
  let next = 0;

  await Promise.all(
    Array.from({ length: POOL }, async () => {
      while (next < requirements.length) {
        const index = next++;
        const requirement = requirements[index] as string;
        const answer = await matchesAccordingToCargo(requirement, VERSIONS);

        cases[index] =
          'invalid' in answer
            ? { invalid: true, requirement }
            : { matches: [...answer.matches], requirement };
      }
    }),
  );

  writeFileSync(
    path.join(__dirname, '..', 'fixtures', 'cargo', 'requirements.json'),
    `${JSON.stringify({ cargo, versions: VERSIONS, cases }, undefined, 1)}\n`,
  );
  console.log(`${cargo}: ${String(cases.length)} requirements`);
}

void main();
