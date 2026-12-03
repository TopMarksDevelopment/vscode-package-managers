import assert from 'node:assert/strict';

import type { UncheckedPackage } from '../webview/unchecked';
import { uncheckedNotices } from '../webview/unchecked';

const NO_VERSION = 'No version is locked or pinned, so there is nothing to compare.';
const gap = (project: string, reason = NO_VERSION): UncheckedPackage['gaps'][number] => ({
  project,
  reason,
});

describe('what the Vulnerable and Updates tabs say was not checked', () => {
  it('says nothing when everything was checked', () => {
    assert.deepEqual(uncheckedNotices([], 'updates'), []);
  });

  it('names a package no project could be checked for, with the reason when it is one', () => {
    assert.deepEqual(
      uncheckedNotices(
        [
          { checkedSomewhere: false, gaps: [gap('app'), gap('library')], name: 'click' },
          { checkedSomewhere: false, gaps: [gap('app')], name: 'PyYAML' },
        ],
        'vulnerabilities',
      ),
      [`2 packages were not checked for vulnerabilities: click, PyYAML. ${NO_VERSION}`],
    );
  });

  it('does not call a package unchecked when it was checked in one project and not in another', () => {
    // Seen in the sandbox: Jinja2 is pinned in a requirements file, where it has an advisory, and
    // is a range with no lock in another project. "Jinja2 was not checked" above a list that names
    // Jinja2 as vulnerable read as a contradiction.
    const notices = uncheckedNotices(
      [
        { checkedSomewhere: false, gaps: [gap('app')], name: 'click' },
        { checkedSomewhere: true, gaps: [gap('app')], name: 'Jinja2' },
        {
          checkedSomewhere: true,
          gaps: [gap('app'), gap('library'), gap('app')],
          name: 'requests',
        },
      ],
      'vulnerabilities',
    );

    assert.deepEqual(notices, [
      `1 package was not checked for vulnerabilities: click. ${NO_VERSION}`,
      `2 packages were checked for vulnerabilities in some projects and not in others. Not checked: Jinja2 in app; requests in app, library. ${NO_VERSION}`,
    ]);
    assert.doesNotMatch(notices[0] ?? '', /Jinja2|requests/u);
  });

  it('sends the reader to the rows when the reasons differ', () => {
    assert.deepEqual(
      uncheckedNotices(
        [
          { checkedSomewhere: false, gaps: [gap('app')], name: 'click' },
          {
            checkedSomewhere: false,
            gaps: [gap('app', 'It was not found on PyPI.')],
            name: 'gone',
          },
        ],
        'updates',
      ),
      ['2 packages were not checked for updates: click, gone. Each one’s details say why.'],
    );
  });
});
