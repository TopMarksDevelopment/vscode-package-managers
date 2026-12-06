import assert from 'node:assert/strict';

import { reportApplied } from '../extension/packages/outcomeReport';
import type { OperationPlan, PlannedFileChange } from '../extension/packages/packageOperations';

const change = (name: string): PlannedFileChange => ({
  after: 'after',
  before: 'before',
  displayPath: `${name}/${name}.csproj`,
  location: `/repo/${name}/${name}.csproj`,
});

const changes = ['A', 'B', 'C'].map(change);
const plan: OperationPlan = {
  changes,
  changedProjects: [],
  descriptions: [],
  indirectlyAffectedProjects: [],
  skipped: [],
  steps: changes.map((entry) => [entry]),
};

describe('reportApplied', () => {
  it('says how many files were updated, and nothing about a cancel when none was left', () => {
    assert.deepEqual(reportApplied('Updating 3 packages', plan, changes, 0), {
      level: 'information',
      message: 'Updating 3 packages completed: 3 files updated.',
    });
  });

  it('counts the files that were written, and says how many steps a cancel left', () => {
    assert.deepEqual(reportApplied('Updating 3 packages', plan, changes.slice(0, 1), 2), {
      level: 'warning',
      message:
        'Updating 3 packages completed: 1 file updated. Stopped because you cancelled: 2 steps not run, after the one under way finished.',
    });
  });

  it('keeps saying how many projects were skipped', () => {
    assert.match(
      reportApplied('Updating', { ...plan, skipped: ['x', 'y'] }, changes, 0).message,
      /2 projects skipped; see the output channel\.$/u,
    );
  });
});
