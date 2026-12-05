import assert from 'node:assert/strict';

import { namedSentence } from '../webview/nameList';
import type { UncheckedPackage } from '../webview/unchecked';
import { uncheckedNotices } from '../webview/unchecked';

/** The notices as the sentences they open with. */
const sentences = (...args: Parameters<typeof uncheckedNotices>): string[] =>
  uncheckedNotices(...args).map(namedSentence);

const NO_VERSION = 'No version is locked or pinned, so there is nothing to compare.';
const gap = (project: string, reason = NO_VERSION): UncheckedPackage['gaps'][number] => ({
  project,
  reason,
});

describe('what the Vulnerable and Updates tabs say was not checked', () => {
  it('says nothing when everything was checked', () => {
    assert.deepEqual(sentences([], 'updates'), []);
  });

  it('names a package no project could be checked for, with the reason when it is one', () => {
    assert.deepEqual(
      sentences(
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
    const notices = sentences(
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
      sentences(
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

  it('names the first few packages, and keeps every one of them for Show all', () => {
    const many = Array.from({ length: 213 }, (_, index) => ({
      checkedSomewhere: false,
      gaps: [gap('app')],
      name: `p${String(index + 1)}`,
    }));
    const [notice] = uncheckedNotices(many, 'vulnerabilities');

    assert.equal(
      notice && namedSentence(notice),
      `213 packages were not checked for vulnerabilities: p1, p2, p3, p4, p5 and 208 more. ${NO_VERSION}`,
    );
    assert.equal(notice?.names.length, 213);
  });

  it('gives the first few projects of each package in the sentence, and all of them in the list', () => {
    const projects = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const [notice] = uncheckedNotices(
      [{ checkedSomewhere: true, gaps: projects.map((project) => gap(project)), name: 'requests' }],
      'updates',
    );

    assert.deepEqual(notice?.names, ['requests in a, b, c, d, e and 2 more']);
    assert.deepEqual(notice?.full, ['requests in a, b, c, d, e, f, g']);
  });
});
