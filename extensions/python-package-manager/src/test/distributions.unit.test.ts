import assert from 'node:assert/strict';

import { assertFast } from '../../../../src/family/test/support/timing';
import { distributionOf } from '../extension/distributions';

describe('what a distribution file name says', () => {
  it('reads the version of a wheel, with or without a build tag, in its one spelling', () => {
    assert.deepEqual(distributionOf('requests-2.31.0-py3-none-any.whl', 'requests'), {
      version: '2.31.0',
      wheel: true,
    });
    assert.deepEqual(
      distributionOf('Sample_Project-1.0_RC1-1-py3-none-any.whl', 'sample.project'),
      {
        version: '1.0rc1',
        wheel: true,
      },
    );
    assert.equal(
      distributionOf(
        'numpy-2.0.0-cp312-cp312-manylinux_2_17_x86_64.manylinux2014_x86_64.whl',
        'NumPy',
      )?.version,
      '2.0.0',
    );
  });

  it('reads the version of an sdist, also one whose name keeps its hyphens', () => {
    assert.deepEqual(distributionOf('requests-2.31.0.tar.gz', 'requests'), {
      version: '2.31.0',
      wheel: false,
    });
    assert.equal(distributionOf('my-long-name-1.0.zip', 'my_long_name')?.version, '1.0');
    assert.equal(
      distributionOf('my_long_name-1.0.post1.tar.bz2', 'my-long-name')?.version,
      '1.0.post1',
    );
    assert.equal(distributionOf('zope.interface-6.0.tgz', 'zope-interface')?.version, '6.0');
  });

  it('takes the split that leaves this project, not a longer or a shorter name', () => {
    assert.equal(distributionOf('a-1-2.tar.gz', 'a')?.version, '1.post2');
    assert.equal(distributionOf('a-1-2.tar.gz', 'a-1')?.version, '2');
    assert.equal(distributionOf('a-b-1.0.tar.gz', 'a'), undefined);
  });

  it('has nothing to say of a file that is not a distribution, or is another project’s', () => {
    for (const [file, project] of [
      ['requests-2.31.0-py3-none-any.whl.metadata', 'requests'],
      ['requests-2.31.0.exe', 'requests'],
      ['other-2.31.0-py3-none-any.whl', 'requests'],
      ['other-2.31.0.tar.gz', 'requests'],
      ['requests-latest-py3-none-any.whl', 'requests'],
      ['requests-2.31.0-py3-none.whl', 'requests'],
      ['requests-2.31.0-1-2-py3-none-any.whl', 'requests'],
      ['requests.tar.gz', 'requests'],
      ['requests-.tar.gz', 'requests'],
      ['-1.0.tar.gz', 'requests'],
      ['../requests-1.0.tar.gz', 'requests'],
      ['requests-1.0.tar.gz', '../requests'],
      ['', 'requests'],
      [`requests-${'1.'.repeat(300)}0.tar.gz`, 'requests'],
    ] as const) {
      assert.equal(distributionOf(file, project), undefined, file);
    }
  });

  it('reads a name of many hyphens in time that grows with its length', () => {
    const name = `${'a-'.repeat(250)}1.0.tar.gz`;

    assertFast('reading a file name', () => {
      for (let round = 0; round < 2000; round += 1) {
        distributionOf(name, 'a');
      }
    });
  });
});
