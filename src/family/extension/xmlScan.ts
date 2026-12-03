/**
 * A position-aware XML scanner, so a manager's own editor can splice edits into the original text
 * and leave every unrelated byte of the file untouched (NuGet's MSBuild files). Reading what a file
 * means stays with each manager's parser on `fast-xml-parser`, and an edited output is always parsed
 * again there before it is written.
 */
export interface XmlAttribute {
  readonly end: number;
  readonly name: string;
  readonly quote: '"' | "'";
  readonly start: number;
  readonly value: string;
  readonly valueEnd: number;
  readonly valueStart: number;
}

export interface XmlElement {
  readonly attributes: readonly XmlAttribute[];
  readonly children: readonly XmlElement[];
  /** Start of `</name>`; equals `openTagEnd` for self-closing elements. */
  readonly closeTagStart: number;
  readonly end: number;
  /** True when the element contains text, CDATA or comments besides child elements. */
  readonly hasOtherContent: boolean;
  readonly name: string;
  readonly openTagEnd: number;
  readonly selfClosing: boolean;
  readonly start: number;
}

export interface TextEdit {
  readonly end: number;
  readonly start: number;
  readonly text: string;
}

export class XmlScanError extends Error {}

interface MutableElement {
  attributes: XmlAttribute[];
  children: MutableElement[];
  closeTagStart: number;
  end: number;
  hasOtherContent: boolean;
  name: string;
  openTagEnd: number;
  selfClosing: boolean;
  start: number;
}

const NAME_PATTERN = /[A-Za-z_:][-A-Za-z0-9_:.]*/uy;

/** `format` names the files in the one message that is about them (a document type declaration). */
export function scanXml(text: string, format = 'this file'): XmlElement {
  const stack: MutableElement[] = [];
  let root: MutableElement | undefined;
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  while (index < text.length) {
    const tagStart = text.indexOf('<', index);
    const textEnd = tagStart === -1 ? text.length : tagStart;

    if (text.slice(index, textEnd).trim().length > 0) {
      const parent = stack.at(-1);

      if (!parent) {
        throw new XmlScanError('Text is not allowed outside the root element.');
      }

      parent.hasOtherContent = true;
    }

    if (tagStart === -1) {
      break;
    }

    if (text.startsWith('<?', tagStart)) {
      index = findTerminator(text, '?>', tagStart);
      continue;
    }

    if (text.startsWith('<!--', tagStart)) {
      index = findTerminator(text, '-->', tagStart);
      markContent(stack);
      continue;
    }

    if (text.startsWith('<![CDATA[', tagStart)) {
      index = findTerminator(text, ']]>', tagStart);
      markContent(stack);
      continue;
    }

    if (text.startsWith('<!', tagStart)) {
      throw new XmlScanError(`Document type declarations are not supported in ${format}.`);
    }

    if (text.startsWith('</', tagStart)) {
      const name = readName(text, tagStart + 2);
      let position = skipWhitespace(text, tagStart + 2 + name.length);

      if (text[position] !== '>') {
        throw new XmlScanError(`Malformed closing tag for ${name}.`);
      }

      position += 1;
      const element = stack.pop();

      if (element?.name !== name) {
        throw new XmlScanError(`Unexpected closing tag ${name}.`);
      }

      element.closeTagStart = tagStart;
      element.end = position;
      index = position;
      continue;
    }

    if (root && stack.length === 0) {
      throw new XmlScanError('Only one root element is allowed.');
    }

    const element = readOpenTag(text, tagStart);
    const parent = stack.at(-1);
    parent?.children.push(element);
    root ??= element;

    if (!element.selfClosing) {
      stack.push(element);
    }

    index = element.openTagEnd;
  }

  if (!root || stack.length > 0) {
    throw new XmlScanError('The XML document is incomplete.');
  }

  return root;
}

export function applyTextEdits(text: string, edits: readonly TextEdit[]): string {
  const sorted = [...edits].sort((left, right) => right.start - left.start || right.end - left.end);

  for (let index = 1; index < sorted.length; index += 1) {
    const later = sorted[index - 1] as TextEdit;
    const earlier = sorted[index] as TextEdit;

    if (earlier.end > later.start) {
      throw new Error('Overlapping XML edits were produced.');
    }
  }

  return sorted.reduce(
    (current, edit) => current.slice(0, edit.start) + edit.text + current.slice(edit.end),
    text,
  );
}

/** Names match exactly, as they do in the read model, so edits target what was reported. */
export function getAttribute(element: XmlElement, name: string): XmlAttribute | undefined {
  return element.attributes.find((attribute) => attribute.name === name);
}

export function getChild(element: XmlElement, name: string): XmlElement | undefined {
  return element.children.find((child) => child.name === name);
}

export function escapeXmlAttribute(value: string, quote: '"' | "'" = '"'): string {
  const escaped = value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
  return quote === '"' ? escaped.replace(/"/gu, '&quot;') : escaped.replace(/'/gu, '&apos;');
}

export function escapeXmlText(value: string): string {
  return value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
}

export function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/giu, (entity, body: string) => {
    const lower = body.toLowerCase();

    if (lower.startsWith('#x')) {
      return String.fromCodePoint(Number.parseInt(lower.slice(2), 16));
    }

    if (lower.startsWith('#')) {
      return String.fromCodePoint(Number.parseInt(lower.slice(1), 10));
    }

    return { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' }[lower] ?? entity;
  });
}

export function detectNewline(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

export function lineStart(text: string, position: number): number {
  const newline = text.lastIndexOf('\n', position - 1);
  return newline === -1 ? 0 : newline + 1;
}

/** The whitespace preceding an element on its line, or undefined when other text precedes it. */
export function lineIndent(text: string, element: XmlElement): string | undefined {
  const prefix = text.slice(lineStart(text, element.start), element.start);
  return /^[ \t]*$/u.test(prefix) ? prefix : undefined;
}

/**
 * The range covering an element's whole lines when it is alone on them, so removing it does not
 * leave an empty indented line behind.
 */
export function fullLineRange(text: string, element: XmlElement): { end: number; start: number } {
  const start = lineStart(text, element.start);
  const before = text.slice(start, element.start);
  let end = element.end;

  while (end < text.length && (text[end] === ' ' || text[end] === '\t')) {
    end += 1;
  }

  const atLineEnd = end === text.length || text[end] === '\r' || text[end] === '\n';

  if (!/^[ \t]*$/u.test(before) || !atLineEnd) {
    return { end: element.end, start: element.start };
  }

  if (text.startsWith('\r\n', end)) {
    end += 2;
  } else if (text[end] === '\n') {
    end += 1;
  }

  return { end, start };
}

function readOpenTag(text: string, tagStart: number): MutableElement {
  const name = readName(text, tagStart + 1);
  const attributes: XmlAttribute[] = [];
  let position = tagStart + 1 + name.length;

  for (;;) {
    const afterWhitespace = skipWhitespace(text, position);

    if (text.startsWith('/>', afterWhitespace)) {
      return createElement(name, tagStart, afterWhitespace + 2, true, attributes);
    }

    if (text[afterWhitespace] === '>') {
      return createElement(name, tagStart, afterWhitespace + 1, false, attributes);
    }

    if (afterWhitespace === position) {
      throw new XmlScanError(`Malformed attributes on ${name}.`);
    }

    const attributeName = readName(text, afterWhitespace);
    let cursor = skipWhitespace(text, afterWhitespace + attributeName.length);

    if (text[cursor] !== '=') {
      throw new XmlScanError(`Attribute ${attributeName} on ${name} has no value.`);
    }

    cursor = skipWhitespace(text, cursor + 1);
    const quote = text[cursor];

    if (quote !== '"' && quote !== "'") {
      throw new XmlScanError(`Attribute ${attributeName} on ${name} is not quoted.`);
    }

    const valueStart = cursor + 1;
    const valueEnd = text.indexOf(quote, valueStart);

    if (valueEnd === -1 || text.slice(valueStart, valueEnd).includes('<')) {
      throw new XmlScanError(`Attribute ${attributeName} on ${name} is not terminated.`);
    }

    if (attributes.some((attribute) => attribute.name === attributeName)) {
      throw new XmlScanError(`Attribute ${attributeName} is repeated on ${name}.`);
    }

    attributes.push({
      end: valueEnd + 1,
      name: attributeName,
      quote,
      start: afterWhitespace,
      value: decodeXmlEntities(text.slice(valueStart, valueEnd)),
      valueEnd,
      valueStart,
    });
    position = valueEnd + 1;
  }
}

function createElement(
  name: string,
  start: number,
  openTagEnd: number,
  selfClosing: boolean,
  attributes: XmlAttribute[],
): MutableElement {
  return {
    attributes,
    children: [],
    closeTagStart: openTagEnd,
    end: openTagEnd,
    hasOtherContent: false,
    name,
    openTagEnd,
    selfClosing,
    start,
  };
}

function readName(text: string, position: number): string {
  NAME_PATTERN.lastIndex = position;
  const match = NAME_PATTERN.exec(text);

  if (!match) {
    throw new XmlScanError(`Expected an XML name at offset ${position}.`);
  }

  return match[0];
}

function skipWhitespace(text: string, position: number): number {
  let cursor = position;

  while (cursor < text.length && /\s/u.test(text[cursor] as string)) {
    cursor += 1;
  }

  return cursor;
}

function findTerminator(text: string, terminator: string, start: number): number {
  const end = text.indexOf(terminator, start);

  if (end === -1) {
    throw new XmlScanError(`Unterminated markup starting at offset ${start}.`);
  }

  return end + terminator.length;
}

function markContent(stack: readonly MutableElement[]): void {
  const parent = stack.at(-1);

  if (parent) {
    parent.hasOtherContent = true;
  }
}
