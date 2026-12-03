import { open } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;
const MAX_COMMENT_LENGTH = 0xffff;

export interface RandomAccessFile {
  read(offset: number, length: number): Promise<Uint8Array>;
  readonly size: number;
}

/**
 * Reads one entry from a zip archive such as a `.nupkg`, touching only the central directory and
 * that entry. ZIP64 archives and encrypted entries are not supported.
 */
export async function readZipEntry(
  file: RandomAccessFile,
  matches: (name: string) => boolean,
  maxBytes: number,
): Promise<Uint8Array | undefined> {
  const tailLength = Math.min(file.size, MAX_COMMENT_LENGTH + 22);
  const tail = await file.read(file.size - tailLength, tailLength);
  const tailView = view(tail);
  let endOffset = -1;

  for (let index = tail.length - 22; index >= 0; index -= 1) {
    if (tailView.getUint32(index, true) === END_OF_CENTRAL_DIRECTORY) {
      endOffset = index;
      break;
    }
  }

  if (endOffset === -1) {
    throw new Error('The package is not a valid zip archive.');
  }

  const entryCount = tailView.getUint16(endOffset + 10, true);
  const directorySize = tailView.getUint32(endOffset + 12, true);
  const directoryOffset = tailView.getUint32(endOffset + 16, true);

  if (directoryOffset + directorySize > file.size) {
    throw new Error('The package zip directory is out of range.');
  }

  const directory = await file.read(directoryOffset, directorySize);
  const directoryView = view(directory);
  let position = 0;

  for (let entry = 0; entry < entryCount && position + 46 <= directory.length; entry += 1) {
    if (directoryView.getUint32(position, true) !== CENTRAL_DIRECTORY_ENTRY) {
      throw new Error('The package zip directory is corrupt.');
    }

    const flags = directoryView.getUint16(position + 8, true);
    const method = directoryView.getUint16(position + 10, true);
    const compressedSize = directoryView.getUint32(position + 20, true);
    const uncompressedSize = directoryView.getUint32(position + 24, true);
    const nameLength = directoryView.getUint16(position + 28, true);
    const extraLength = directoryView.getUint16(position + 30, true);
    const commentLength = directoryView.getUint16(position + 32, true);
    const localHeaderOffset = directoryView.getUint32(position + 42, true);
    const name = new TextDecoder().decode(
      directory.subarray(position + 46, position + 46 + nameLength),
    );
    position += 46 + nameLength + extraLength + commentLength;

    if (!matches(name)) {
      continue;
    }

    if ((flags & 0x1) !== 0 || uncompressedSize > maxBytes || compressedSize > maxBytes) {
      return undefined;
    }

    const localHeader = view(await file.read(localHeaderOffset, 30));

    if (localHeader.getUint32(0, true) !== LOCAL_FILE_HEADER) {
      throw new Error('The package zip entry header is corrupt.');
    }

    const dataOffset =
      localHeaderOffset + 30 + localHeader.getUint16(26, true) + localHeader.getUint16(28, true);
    const data = await file.read(dataOffset, compressedSize);

    if (method === 0) {
      return data;
    }

    if (method === 8) {
      return new Uint8Array(inflateRawSync(data, { maxOutputLength: maxBytes }));
    }

    return undefined;
  }

  return undefined;
}

export async function withRandomAccessFile<T>(
  path: string,
  action: (file: RandomAccessFile) => Promise<T>,
): Promise<T> {
  const handle = await open(path, 'r');

  try {
    const { size } = await handle.stat();
    return await action({
      async read(offset, length) {
        const buffer = new Uint8Array(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        return buffer.subarray(0, bytesRead);
      },
      size,
    });
  } finally {
    await handle.close();
  }
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
