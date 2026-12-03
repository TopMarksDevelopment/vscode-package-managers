/** Decodes without dropping a byte-order mark, so writing the text back preserves it. */
export function decodeText(contents: Uint8Array): string {
  if (isUtf16LittleEndian(contents)) {
    return new TextDecoder('utf-16le', { ignoreBOM: true }).decode(contents);
  }

  if (contents[0] === 0xfe && contents[1] === 0xff) {
    throw new Error('Big-endian UTF-16 MSBuild files are not supported.');
  }

  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(contents);
}

/** Encodes text using the encoding of the file it replaces. */
export function encodeText(text: string, existing: Uint8Array | undefined): Uint8Array {
  return existing && isUtf16LittleEndian(existing)
    ? Buffer.from(text, 'utf16le')
    : new TextEncoder().encode(text);
}

function isUtf16LittleEndian(contents: Uint8Array): boolean {
  return contents[0] === 0xff && contents[1] === 0xfe;
}
