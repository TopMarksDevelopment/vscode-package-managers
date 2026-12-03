import { withPathOutside } from '../extension/pathEntries';
import { itGivesNoPathEntryInTheWorkspace } from './support/pathEntries';

describe('withPathOutside', () => {
  itGivesNoPathEntryInTheWorkspace('a program', (base, platform, cwd, workspaceFolders) =>
    withPathOutside(base, platform, [cwd, ...workspaceFolders]),
  );
});
