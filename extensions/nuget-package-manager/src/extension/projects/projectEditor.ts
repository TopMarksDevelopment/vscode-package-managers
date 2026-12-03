import type { TextEdit, XmlElement } from '../../../../../src/family/extension/xmlScan';
import {
  applyTextEdits,
  detectNewline,
  escapeXmlAttribute,
  escapeXmlText,
  fullLineRange,
  getAttribute,
  getChild,
  lineIndent,
  lineStart,
  scanXml,
} from '../../../../../src/family/extension/xmlScan';

export type PackageItemName = 'GlobalPackageReference' | 'PackageReference' | 'PackageVersion';
export type VersionMetadataName = 'Version' | 'VersionOverride';

export interface VersionMetadata {
  readonly name: VersionMetadataName;
  readonly value: string;
}

const DEFAULT_INDENT = '  ';

/** Sets the version metadata on every item for the package, wherever it is declared. */
export function setPackageItemVersion(
  text: string,
  itemName: PackageItemName,
  id: string,
  version: VersionMetadata,
): string {
  const items = findPackageItems(readProject(text), itemName, id);

  if (items.length === 0) {
    throw new Error(`No ${itemName} for ${id} was found.`);
  }

  return applyTextEdits(
    text,
    items.flatMap((item) => versionEdits(text, item, version)),
  );
}

export function addPackageItem(
  text: string,
  itemName: PackageItemName,
  id: string,
  version?: VersionMetadata,
): string {
  const project = readProject(text);

  if (findPackageItems(project, itemName, id).length > 0) {
    throw new Error(`A ${itemName} for ${id} already exists.`);
  }

  const newline = detectNewline(text);
  const element = formatItem(itemName, id, version);
  const group = project.children.find(
    (child) =>
      child.name === 'ItemGroup' &&
      !getAttribute(child, 'Condition') &&
      child.children.some((item) => item.name === itemName),
  );

  if (!group) {
    return applyTextEdits(text, [newGroupEdit(text, project, element, newline)]);
  }

  const siblings = group.children.filter((item) => item.name === itemName);
  const lowerId = id.toLowerCase();
  const ids = siblings.map((item) => readItemId(item)?.toLowerCase() ?? '');
  const sorted = ids.every((value, index) => index === 0 || (ids[index - 1] as string) <= value);
  const insertBefore = sorted
    ? siblings.find((_, index) => (ids[index] as string) > lowerId)
    : undefined;

  if (insertBefore) {
    const indent = lineIndent(text, insertBefore);
    const position =
      indent === undefined ? insertBefore.start : lineStart(text, insertBefore.start);
    const insertion = indent === undefined ? `${element} ` : `${indent}${element}${newline}`;
    return applyTextEdits(text, [{ end: position, start: position, text: insertion }]);
  }

  const last = siblings.at(-1) as XmlElement;
  const indent = lineIndent(text, last) ?? itemIndent(text, project);
  return applyTextEdits(text, [
    { end: last.end, start: last.end, text: `${newline}${indent}${element}` },
  ]);
}

/** Removes every item for the package, and any item group the removal leaves empty. */
export function removePackageItems(text: string, itemName: PackageItemName, id: string): string {
  const project = readProject(text);
  const edits: TextEdit[] = [];

  for (const group of project.children.filter((child) => child.name === 'ItemGroup')) {
    const matches = group.children.filter((item) => isPackageItem(item, itemName, id));

    if (matches.length === 0) {
      continue;
    }

    if (matches.length === group.children.length && !group.hasOtherContent) {
      edits.push({ ...groupRemovalRange(text, group), text: '' });
      continue;
    }

    edits.push(...matches.map((item) => ({ ...fullLineRange(text, item), text: '' })));
  }

  if (edits.length === 0) {
    throw new Error(`No ${itemName} for ${id} was found.`);
  }

  return applyTextEdits(text, edits);
}

export function findPackageItems(
  project: XmlElement,
  itemName: PackageItemName,
  id: string,
): XmlElement[] {
  return project.children
    .filter((child) => child.name === 'ItemGroup')
    .flatMap((group) => group.children.filter((item) => isPackageItem(item, itemName, id)));
}

function readProject(text: string): XmlElement {
  const root = scanXml(text, 'MSBuild files');

  if (root.name !== 'Project') {
    throw new Error('The file does not contain a Project root element.');
  }

  return root;
}

function isPackageItem(item: XmlElement, itemName: PackageItemName, id: string): boolean {
  return item.name === itemName && readItemId(item)?.toLowerCase() === id.toLowerCase();
}

function readItemId(item: XmlElement): string | undefined {
  const value = (getAttribute(item, 'Include') ?? getAttribute(item, 'Update'))?.value.trim();
  return value && value.length > 0 ? value : undefined;
}

function versionEdits(text: string, item: XmlElement, version: VersionMetadata): TextEdit[] {
  const attribute = getAttribute(item, version.name);
  const child = getChild(item, version.name);
  const edits: TextEdit[] = [];

  if (attribute) {
    edits.push({
      end: attribute.valueEnd,
      start: attribute.valueStart,
      text: escapeXmlAttribute(version.value, attribute.quote),
    });
  }

  if (child) {
    if (
      child.children.length > 0 ||
      text.slice(child.openTagEnd, child.closeTagStart).includes('<')
    ) {
      throw new Error(
        `The ${version.name} element of ${readItemId(item) ?? item.name} contains markup.`,
      );
    }

    edits.push(
      child.selfClosing
        ? {
            end: child.end,
            start: child.start,
            text: `<${child.name}>${escapeXmlText(version.value)}</${child.name}>`,
          }
        : { end: child.closeTagStart, start: child.openTagEnd, text: escapeXmlText(version.value) },
    );
  }

  if (edits.length === 0) {
    const anchor = getAttribute(item, 'Include') ?? getAttribute(item, 'Update');

    if (!anchor) {
      throw new Error(`${item.name} has no Include or Update attribute.`);
    }

    edits.push({
      end: anchor.end,
      start: anchor.end,
      text: ` ${version.name}="${escapeXmlAttribute(version.value)}"`,
    });
  }

  return edits;
}

function formatItem(itemName: PackageItemName, id: string, version?: VersionMetadata): string {
  const versionAttribute = version ? ` ${version.name}="${escapeXmlAttribute(version.value)}"` : '';
  return `<${itemName} Include="${escapeXmlAttribute(id)}"${versionAttribute} />`;
}

function newGroupEdit(
  text: string,
  project: XmlElement,
  element: string,
  newline: string,
): TextEdit {
  if (project.selfClosing) {
    throw new Error('The Project element is empty and self-closing.');
  }

  const unit = indentUnit(text, project);
  const lastChild = project.children.at(-1);

  if (!lastChild) {
    const group = `${unit}<ItemGroup>${newline}${unit}${unit}${element}${newline}${unit}</ItemGroup>${newline}`;
    return { end: project.closeTagStart, start: project.closeTagStart, text: `${newline}${group}` };
  }

  const groupIndent = lineIndent(text, project.children[0] as XmlElement) ?? unit;
  const group = `${groupIndent}<ItemGroup>${newline}${groupIndent}${unit}${element}${newline}${groupIndent}</ItemGroup>`;
  return { end: lastChild.end, start: lastChild.end, text: `${newline}${newline}${group}` };
}

function itemIndent(text: string, project: XmlElement): string {
  const groupIndent = lineIndent(text, project.children[0] ?? project) ?? '';
  return `${groupIndent}${indentUnit(text, project)}`;
}

/** Infers one indentation level from an existing group and its children. */
function indentUnit(text: string, project: XmlElement): string {
  for (const group of project.children) {
    const groupIndent = lineIndent(text, group);

    for (const child of group.children) {
      const childIndent = lineIndent(text, child);

      if (
        groupIndent !== undefined &&
        childIndent !== undefined &&
        childIndent.length > groupIndent.length &&
        childIndent.startsWith(groupIndent)
      ) {
        return childIndent.slice(groupIndent.length);
      }
    }
  }

  const firstChildIndent = project.children[0] ? lineIndent(text, project.children[0]) : undefined;
  return firstChildIndent && firstChildIndent.length > 0 ? firstChildIndent : DEFAULT_INDENT;
}

/** Removes a whole group and the blank separator line an earlier insertion would have added. */
function groupRemovalRange(text: string, group: XmlElement): { end: number; start: number } {
  const range = fullLineRange(text, group);

  if (range.start === group.start || range.start === 0) {
    return range;
  }

  const previousLineStart = lineStart(text, range.start - 1);
  const previousLine = text.slice(previousLineStart, range.start);
  const nextLineEnd = text.indexOf('\n', range.end);
  const nextLine = text.slice(range.end, nextLineEnd === -1 ? text.length : nextLineEnd);

  if (/^[ \t]*\r?\n$/u.test(previousLine) && /^[ \t]*(?:\r?$|<\/Project\s*>)/u.test(nextLine)) {
    return { end: range.end, start: previousLineStart };
  }

  return range;
}
