import assert from 'node:assert/strict';

import { scanXml, XmlScanError } from '../extension/xmlScan';

describe('xmlScan', () => {
  it('rejects document type declarations and malformed markup', () => {
    assert.throws(() => scanXml('<!DOCTYPE x [<!ENTITY a "b">]><Project />'), XmlScanError);
    assert.throws(() => scanXml('<Project><ItemGroup></Project>'), XmlScanError);
    assert.throws(() => scanXml('<Project a=b />'), XmlScanError);
    assert.throws(() => scanXml('<Project /><Project />'), XmlScanError);
  });

  it('names the format in the refusal of a document type declaration', () => {
    assert.throws(() => scanXml('<!DOCTYPE p><p />', 'MSBuild files'), {
      message: 'Document type declarations are not supported in MSBuild files.',
    });
    assert.throws(() => scanXml('<!DOCTYPE p><p />'), {
      message: 'Document type declarations are not supported in this file.',
    });
  });

  it('records positions that slice back to the original markup', () => {
    const text =
      '\uFEFF<?xml version="1.0"?><Project><ItemGroup><A Include="x&amp;y" /></ItemGroup></Project>';
    const project = scanXml(text);
    const item = project.children[0]?.children[0];
    assert.ok(item);

    assert.equal(text.slice(item.start, item.end), '<A Include="x&amp;y" />');
    assert.equal(item.attributes[0]?.value, 'x&y');
  });
});
