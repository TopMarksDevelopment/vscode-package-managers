import assert from 'node:assert/strict';

import type { DependencyLocator, PomEdit } from '../extension/pomEdit';
import { applyPomEdits } from '../extension/pomEdit';
import { readPom } from '../extension/pomXml';

const lines = (...values: string[]): string => values.join('\n');

const POM = lines(
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<project xmlns="http://maven.apache.org/POM/4.0.0">',
  '  <modelVersion>4.0.0</modelVersion>',
  '  <groupId>org.example</groupId>',
  '  <artifactId>app</artifactId>',
  '  <version>1.0.0</version>',
  '  <properties>',
  '    <guava.version>31.1-jre</guava.version>',
  '    <!-- kept -->',
  '    <junit.version>4.13.2</junit.version>',
  '  </properties>',
  '  <dependencyManagement>',
  '    <dependencies>',
  '      <dependency>',
  '        <groupId>org.apache.commons</groupId>',
  '        <artifactId>commons-lang3</artifactId>',
  '        <version>3.12.0</version>',
  '      </dependency>',
  '    </dependencies>',
  '  </dependencyManagement>',
  '  <dependencies>',
  '    <dependency>',
  '      <groupId>com.google.guava</groupId>',
  '      <artifactId>guava</artifactId>',
  '      <version>${guava.version}</version>',
  '    </dependency>',
  '',
  '    <dependency>',
  '      <groupId>org.slf4j</groupId>',
  '      <artifactId>slf4j-api</artifactId>',
  '      <version>2.0.9</version>',
  '    </dependency>',
  '  </dependencies>',
  '</project>',
  '',
);

const slf4j: DependencyLocator = {
  artifactId: 'slf4j-api',
  groupId: 'org.slf4j',
  section: 'dependencies',
};

function edited(text: string, ...edits: PomEdit[]): string {
  const result = applyPomEdits(text, edits);
  assert.ok(result.ok, result.ok ? '' : result.reason);
  return result.text;
}

function refused(text: string, ...edits: PomEdit[]): string {
  const result = applyPomEdits(text, edits);
  assert.equal(result.ok, false, 'the edit should be refused');
  return result.ok ? '' : result.reason;
}

describe('pomEdit', () => {
  describe('replacing a version', () => {
    it('changes a property and nothing else, comments and all', () => {
      const after = edited(POM, {
        kind: 'setProperty',
        name: 'guava.version',
        value: '33.0.0-jre',
      });

      assert.equal(after, POM.replace('31.1-jre', '33.0.0-jre'));
    });

    it('changes a literal version in a dependency and in dependencyManagement', () => {
      const after = edited(
        POM,
        { dependency: slf4j, kind: 'setVersion', value: '2.0.13' },
        {
          dependency: {
            artifactId: 'commons-lang3',
            groupId: 'org.apache.commons',
            section: 'managed',
          },
          kind: 'setVersion',
          value: '3.14.0',
        },
      );

      assert.equal(after, POM.replace('2.0.9', '2.0.13').replace('3.12.0', '3.14.0'));
    });

    it('keeps the whitespace around a value, a byte-order mark and CRLF line endings', () => {
      const text = `\uFEFF${POM.replace('<version>2.0.9</version>', '<version>\n        2.0.9\n      </version>').replaceAll('\n', '\r\n')}`;
      const after = edited(text, { dependency: slf4j, kind: 'setVersion', value: '2.0.13' });

      assert.equal(after, text.replace('2.0.9', '2.0.13'));
    });

    it('finds a dependency whose coordinates are written with spaces or a comment between elements', () => {
      const text = POM.replace(
        '<groupId>org.slf4j</groupId>',
        '<!-- logging --><groupId> org.slf4j </groupId>',
      );

      assert.equal(
        edited(text, { dependency: slf4j, kind: 'setVersion', value: '2.0.13' }),
        text.replace('2.0.9', '2.0.13'),
      );
    });

    it('refuses a version whose element holds a comment, CDATA or a character reference', () => {
      for (const written of [
        '2.0.9<!-- pinned -->',
        '<!-- pinned -->2.0.9',
        '<![CDATA[2.0.9]]>',
        '2.0.&#57;',
        '2.0.9&#x20;',
      ]) {
        const text = POM.replace('<version>2.0.9</version>', `<version>${written}</version>`);
        const reason = refused(text, { dependency: slf4j, kind: 'setVersion', value: '2.0.13' });

        assert.match(reason, /comment|CDATA|reference/u, written);
      }
    });

    it('refuses a property whose element holds a comment or CDATA', () => {
      const text = POM.replace(
        '<guava.version>31.1-jre</guava.version>',
        '<guava.version><![CDATA[31.1-jre]]></guava.version>',
      );

      assert.match(
        refused(text, { kind: 'setProperty', name: 'guava.version', value: '33.0.0-jre' }),
        /CDATA/u,
      );
    });

    it('refuses an empty element written as <version/>', () => {
      const text = POM.replace('<version>2.0.9</version>', '<version/>');

      assert.ok(refused(text, { dependency: slf4j, kind: 'setVersion', value: '2.0.13' }));
    });

    it('refuses a property defined twice and a dependency declared twice', () => {
      const twice = POM.replace(
        '<junit.version>4.13.2</junit.version>',
        '<junit.version>4.13.2</junit.version><guava.version>32.0-jre</guava.version>',
      );

      assert.match(
        refused(twice, { kind: 'setProperty', name: 'guava.version', value: '33.0.0-jre' }),
        /more than (?:one|once)/u,
      );

      const repeated = POM.replace(
        '  </dependencies>\n</project>',
        '    <dependency><groupId>org.slf4j</groupId><artifactId>slf4j-api</artifactId><version>1.7.36</version></dependency>\n  </dependencies>\n</project>',
      );

      assert.match(
        refused(repeated, { dependency: slf4j, kind: 'setVersion', value: '2.0.13' }),
        /more than (?:one|once)/u,
      );
    });

    it('refuses a property or a dependency that is not there, rather than adding it', () => {
      assert.ok(refused(POM, { kind: 'setProperty', name: 'nope', value: '1' }));
      assert.ok(
        refused(POM, {
          dependency: { ...slf4j, artifactId: 'slf4j-simple' },
          kind: 'setVersion',
          value: '1',
        }),
      );
      // A dependency with no <version> takes its version from management: there is nothing to replace.
      assert.ok(
        refused(POM.replace('      <version>2.0.9</version>\n', ''), {
          dependency: slf4j,
          kind: 'setVersion',
          value: '2.0.13',
        }),
      );
    });

    it('changes the dependency in the profile named, and only there', () => {
      const text = POM.replace(
        '</project>',
        lines(
          '  <profiles>',
          '    <profile>',
          '      <id>legacy</id>',
          '      <dependencies>',
          '        <dependency>',
          '          <groupId>org.slf4j</groupId>',
          '          <artifactId>slf4j-api</artifactId>',
          '          <version>1.7.36</version>',
          '        </dependency>',
          '      </dependencies>',
          '    </profile>',
          '  </profiles>',
          '</project>',
        ),
      );
      const after = edited(text, {
        dependency: { ...slf4j, profile: 'legacy' },
        kind: 'setVersion',
        value: '1.7.36-fixed',
      });

      assert.equal(after, text.replace('1.7.36', '1.7.36-fixed'));
    });

    it('refuses a value that would need escaping or is not a version', () => {
      for (const value of ['1.0</version><x>', '1 & 2', '${other}', '', 'a'.repeat(201), '1\n2']) {
        assert.ok(refused(POM, { dependency: slf4j, kind: 'setVersion', value }), value);
      }
    });

    it('two edits of the same element are refused, not applied one over the other', () => {
      assert.ok(
        refused(
          POM,
          { kind: 'setProperty', name: 'guava.version', value: '32.0.0-jre' },
          { kind: 'setProperty', name: 'guava.version', value: '33.0.0-jre' },
        ),
      );
    });
  });

  describe('refusing a document it cannot edit safely', () => {
    it('refuses a document type declaration, with or without entities', () => {
      for (const declaration of [
        '<!DOCTYPE project>',
        '<!DOCTYPE project [<!ENTITY v "2.0.9">]>',
        '<!DOCTYPE project SYSTEM "file:///etc/passwd">',
      ]) {
        const text = POM.replace('<project', `${declaration}\n<project`);

        assert.match(
          refused(text, { dependency: slf4j, kind: 'setVersion', value: '2.0.13' }),
          /document type/u,
        );
      }
    });

    it('refuses an entity Maven would refuse', () => {
      const text = POM.replace('<version>2.0.9</version>', '<version>&v;</version>');

      assert.ok(refused(text, { dependency: slf4j, kind: 'setVersion', value: '2.0.13' }));
    });

    it('refuses a file that says it is not UTF-8', () => {
      const text = POM.replace('encoding="UTF-8"', 'encoding="ISO-8859-1"');

      assert.match(
        refused(text, { dependency: slf4j, kind: 'setVersion', value: '2.0.13' }),
        /ISO-8859-1/u,
      );
      // UTF-8 spelled another way is UTF-8.
      assert.ok(
        applyPomEdits(POM.replace('encoding="UTF-8"', "encoding='utf8'"), [
          { dependency: slf4j, kind: 'setVersion', value: '2.0.13' },
        ]).ok,
      );
    });

    it('refuses prefixed elements', () => {
      const text = POM.replace(
        '<project xmlns="http://maven.apache.org/POM/4.0.0">',
        '<project xmlns="http://maven.apache.org/POM/4.0.0" xmlns:m="http://maven.apache.org/POM/4.0.0">',
      ).replace('<modelVersion>4.0.0</modelVersion>', '<m:modelVersion>4.0.0</m:modelVersion>');

      assert.match(
        refused(text, { dependency: slf4j, kind: 'setVersion', value: '2.0.13' }),
        /prefix/u,
      );
    });

    it('refuses malformed XML and a document that is not a POM', () => {
      assert.ok(
        refused(POM.replace('</dependencies>\n</project>', '</project>'), {
          dependency: slf4j,
          kind: 'setVersion',
          value: '2.0.13',
        }),
      );
      assert.ok(
        refused('<settings><dependencies/></settings>', {
          dependency: slf4j,
          kind: 'setVersion',
          value: '2.0.13',
        }),
      );
    });

    it('treats a name such as __proto__ as a name', () => {
      const text = POM.replace(
        '<junit.version>4.13.2</junit.version>',
        '<junit.version>4.13.2</junit.version><__proto__>1</__proto__><constructor>2</constructor>',
      );

      assert.equal(
        edited(text, { kind: 'setProperty', name: '__proto__', value: '3' }),
        text.replace('<__proto__>1</__proto__>', '<__proto__>3</__proto__>'),
      );
    });
  });

  describe('adding a dependency', () => {
    it('adds after the last dependency, indented as its siblings, with the file line ending', () => {
      const crlf = POM.replaceAll('\n', '\r\n');
      const after = edited(crlf, {
        artifactId: 'commons-io',
        groupId: 'commons-io',
        kind: 'addDependency',
        version: '2.16.1',
      });

      assert.equal(
        after,
        crlf.replace(
          '      <version>2.0.9</version>\r\n    </dependency>\r\n',
          [
            '      <version>2.0.9</version>',
            '    </dependency>',
            '    <dependency>',
            '      <groupId>commons-io</groupId>',
            '      <artifactId>commons-io</artifactId>',
            '      <version>2.16.1</version>',
            '    </dependency>',
            '',
          ].join('\r\n'),
        ),
      );
      assert.ok(readPom(after).ok);
    });

    it('adds without a version when asked to, for a managed artifact', () => {
      const after = edited(POM, {
        artifactId: 'commons-lang3',
        groupId: 'org.apache.commons',
        kind: 'addDependency',
      });

      assert.match(
        after,
        /<artifactId>commons-lang3<\/artifactId>\n {4}<\/dependency>\n {2}<\/dependencies>/u,
      );
    });

    it('adds to an empty list, on its own lines or written on one line', () => {
      const empty = lines(
        '<project>',
        '  <modelVersion>4.0.0</modelVersion>',
        '  <groupId>g</groupId>',
        '  <artifactId>a</artifactId>',
        '  <version>1</version>',
        '  <dependencies>',
        '  </dependencies>',
        '</project>',
      );
      const add: PomEdit = { artifactId: 'b', groupId: 'g', kind: 'addDependency', version: '2' };

      assert.equal(
        edited(empty, add),
        empty.replace(
          '  <dependencies>\n  </dependencies>',
          lines(
            '  <dependencies>',
            '    <dependency>',
            '      <groupId>g</groupId>',
            '      <artifactId>b</artifactId>',
            '      <version>2</version>',
            '    </dependency>',
            '  </dependencies>',
          ),
        ),
      );

      const oneLine = empty.replace(
        '<dependencies>\n  </dependencies>',
        '<dependencies></dependencies>',
      );

      assert.ok(readPom(edited(oneLine, add)).ok);
    });

    it('follows a list written one dependency to a line', () => {
      const compact = lines(
        '<project>',
        '\t<modelVersion>4.0.0</modelVersion>',
        '\t<groupId>g</groupId><artifactId>a</artifactId><version>1</version>',
        '\t<dependencies>',
        '\t\t<dependency><groupId>g</groupId><artifactId>b</artifactId><version>1</version></dependency>',
        '\t</dependencies>',
        '</project>',
      );

      assert.equal(
        edited(compact, { artifactId: 'c', groupId: 'g', kind: 'addDependency', version: '3' }),
        compact.replace(
          '</dependency>\n',
          '</dependency>\n\t\t<dependency><groupId>g</groupId><artifactId>c</artifactId><version>3</version></dependency>\n',
        ),
      );
    });

    it('refuses a POM with no <dependencies>, or one written <dependencies/>, and an artifact already there', () => {
      const none = `${POM.slice(0, POM.lastIndexOf('  <dependencies>'))}</project>\n`;
      const add: PomEdit = { artifactId: 'x', groupId: 'g', kind: 'addDependency', version: '1' };

      assert.match(refused(none, add), /<dependencies>/u);
      assert.ok(refused(none.replace('</project>', '  <dependencies/>\n</project>'), add));
      assert.match(
        refused(POM, {
          artifactId: 'slf4j-api',
          groupId: 'org.slf4j',
          kind: 'addDependency',
          version: '1',
        }),
        /already/u,
      );
    });

    it('refuses coordinates that are not plain', () => {
      for (const [groupId, artifactId] of [
        ['../..', 'x'],
        ['g', 'a/b'],
        ['${evil}', 'x'],
        ['g', '<x>'],
      ]) {
        assert.ok(
          refused(POM, {
            artifactId: artifactId ?? '',
            groupId: groupId ?? '',
            kind: 'addDependency',
            version: '1',
          }),
        );
      }
    });
  });

  describe('removing a dependency', () => {
    it("removes the dependency's whole lines and does not leave a blank line doubled", () => {
      const after = edited(POM, {
        dependency: {
          artifactId: 'guava',
          groupId: 'com.google.guava',
          section: 'dependencies',
        },
        kind: 'removeDependency',
      });

      assert.equal(
        after,
        POM.replace(
          lines(
            '    <dependency>',
            '      <groupId>com.google.guava</groupId>',
            '      <artifactId>guava</artifactId>',
            '      <version>${guava.version}</version>',
            '    </dependency>',
            '',
            '',
          ),
          '',
        ),
      );
    });

    it('removes the last dependency and leaves the list', () => {
      const after = edited(POM, { dependency: slf4j, kind: 'removeDependency' });

      assert.ok(!after.includes('slf4j'));
      assert.ok(readPom(after).ok);
      assert.match(after, /<\/dependency>\n\n {2}<\/dependencies>/u);
    });

    it('refuses a dependency declared twice', () => {
      const repeated = POM.replace(
        '  </dependencies>\n</project>',
        '    <dependency><groupId>org.slf4j</groupId><artifactId>slf4j-api</artifactId></dependency>\n  </dependencies>\n</project>',
      );

      assert.ok(refused(repeated, { dependency: slf4j, kind: 'removeDependency' }));
    });

    it('tells a classifier apart', () => {
      const text = POM.replace(
        '  </dependencies>\n</project>',
        '    <dependency><groupId>org.slf4j</groupId><artifactId>slf4j-api</artifactId><classifier>sources</classifier><version>2.0.9</version></dependency>\n  </dependencies>\n</project>',
      );
      const after = edited(text, {
        dependency: { ...slf4j, classifier: 'sources' },
        kind: 'removeDependency',
      });

      assert.ok(!after.includes('<classifier>'));
      assert.ok(after.includes('<artifactId>slf4j-api</artifactId>'));
    });
  });
});
