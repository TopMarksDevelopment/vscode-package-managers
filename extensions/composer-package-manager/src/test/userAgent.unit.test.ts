import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { PRODUCT, userAgent } from '../extension/userAgent';

describe('userAgent', () => {
  it('names the extension, its version and a way to reach whoever runs it', () => {
    assert.equal(
      userAgent('0.1.0'),
      'top-marks-composer-package-manager/0.1.0 (+mailto:community+composerpm@topmarksdevelopment.com)',
    );
  });

  it('names the extension as its manifest does, so the two cannot drift apart', () => {
    const manifest = JSON.parse(
      readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'),
    ) as { name: string; version: string };

    assert.equal(PRODUCT, manifest.name);
    assert.ok(userAgent(manifest.version).startsWith(`${manifest.name}/${manifest.version} (`));
  });
});
