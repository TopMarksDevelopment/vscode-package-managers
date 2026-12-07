// Shrinks a screenshot by turning it into a 256-colour palette PNG, with no image library: the
// workbench is mostly flat colour, so only the anti-aliased edges of text lose a little, and the
// file is about a third of what Chromium writes. Reads only what Chromium's screenshots are:
// 8-bit RGB or RGBA, not interlaced. Alpha is dropped; a screenshot of a window is opaque.
import { Buffer } from 'node:buffer';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** @param {Buffer} png */
export function optimisePng(png) {
  const { width, height, pixels } = decode(png);
  const { palette, indices } = quantise(pixels, width * height);
  return encode(width, height, palette, indices);
}

/** @param {Buffer} png */
function decode(png) {
  if (!png.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error('Not a PNG');
  }

  let offset = 8;
  let header;
  const data = [];

  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('latin1', offset + 4, offset + 8);
    const body = png.subarray(offset + 8, offset + 8 + length);

    if (type === 'IHDR') {
      header = {
        bitDepth: body[8],
        colourType: body[9],
        height: body.readUInt32BE(4),
        interlace: body[12],
        width: body.readUInt32BE(0),
      };
    } else if (type === 'IDAT') {
      data.push(body);
    }

    offset += 12 + length;
  }

  const channels = { 2: 3, 6: 4 }[header.colourType];

  if (header.bitDepth !== 8 || !channels || header.interlace !== 0) {
    throw new Error('Only 8-bit, non-interlaced RGB or RGBA PNGs are supported');
  }

  const { width, height } = header;
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * channels;
  const rows = Buffer.alloc(stride * height);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = y * stride;

    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? rows[out + x - channels] : 0;
      const up = y > 0 ? rows[out + x - stride] : 0;
      const upLeft = y > 0 && x >= channels ? rows[out + x - stride - channels] : 0;
      let predictor = 0;

      if (filter === 1) {
        predictor = left;
      } else if (filter === 2) {
        predictor = up;
      } else if (filter === 3) {
        predictor = (left + up) >> 1;
      } else if (filter === 4) {
        const estimate = left + up - upLeft;
        const toLeft = Math.abs(estimate - left);
        const toUp = Math.abs(estimate - up);
        const toUpLeft = Math.abs(estimate - upLeft);
        predictor = toLeft <= toUp && toLeft <= toUpLeft ? left : toUp <= toUpLeft ? up : upLeft;
      }

      rows[out + x] = (line[x] + predictor) & 0xff;
    }
  }

  const pixels = new Uint32Array(width * height);

  for (let index = 0; index < pixels.length; index++) {
    const at = index * channels;
    pixels[index] = (rows[at] << 16) | (rows[at + 1] << 8) | rows[at + 2];
  }

  return { height, pixels, width };
}

/**
 * Median cut over the distinct colours, weighted by how often each appears, then every pixel takes
 * its nearest palette entry. An image with 256 colours or fewer keeps them exactly.
 */
function quantise(pixels, count) {
  const counts = new Map();

  for (let index = 0; index < count; index++) {
    counts.set(pixels[index], (counts.get(pixels[index]) ?? 0) + 1);
  }

  const channel = (colour, shift) => (colour >> shift) & 0xff;
  let boxes = [[...counts.keys()]];

  while (boxes.length < 256) {
    // Split the box that covers the most pixels across its widest channel.
    let chosen = -1;
    let most = 0;

    for (const [index, box] of boxes.entries()) {
      const weight = box.length > 1 ? box.reduce((sum, colour) => sum + counts.get(colour), 0) : 0;

      if (weight > most) {
        most = weight;
        chosen = index;
      }
    }

    if (chosen === -1) {
      break;
    }

    const box = boxes[chosen];
    const ranges = [16, 8, 0].map((shift) => {
      const values = box.map((colour) => channel(colour, shift));
      return { range: Math.max(...values) - Math.min(...values), shift };
    });
    const { shift } = ranges.sort((a, b) => b.range - a.range)[0];
    box.sort((a, b) => channel(a, shift) - channel(b, shift));
    let half = most / 2;
    let split = 1;

    for (; split < box.length - 1; split++) {
      half -= counts.get(box[split - 1]);

      if (half <= 0) {
        break;
      }
    }

    boxes = [
      ...boxes.slice(0, chosen),
      box.slice(0, split),
      box.slice(split),
      ...boxes.slice(chosen + 1),
    ];
  }

  const palette = boxes.map((box) => {
    let total = 0;
    const sums = [0, 0, 0];

    for (const colour of box) {
      const weight = counts.get(colour);
      total += weight;
      sums[0] += channel(colour, 16) * weight;
      sums[1] += channel(colour, 8) * weight;
      sums[2] += channel(colour, 0) * weight;
    }

    return sums.map((sum) => Math.round(sum / total));
  });
  const nearest = new Map();

  for (const colour of counts.keys()) {
    let best = 0;
    let bestDistance = Infinity;

    for (const [index, [r, g, b]] of palette.entries()) {
      const distance =
        (channel(colour, 16) - r) ** 2 +
        (channel(colour, 8) - g) ** 2 +
        (channel(colour, 0) - b) ** 2;

      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
      }
    }

    nearest.set(colour, best);
  }

  const indices = new Uint8Array(count);

  for (let index = 0; index < count; index++) {
    indices[index] = nearest.get(pixels[index]);
  }

  return { indices, palette };
}

function chunk(type, body) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, checksum]);
}

function encode(width, height, palette, indices) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 3;
  // Filter "none" on every row: palette indices are not magnitudes, so prediction does not help.
  const rows = Buffer.alloc((width + 1) * height);

  for (let y = 0; y < height; y++) {
    rows.set(indices.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  }

  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', header),
    chunk('PLTE', Buffer.from(palette.flat())),
    chunk('IDAT', deflateSync(rows, { level: 9, memLevel: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
