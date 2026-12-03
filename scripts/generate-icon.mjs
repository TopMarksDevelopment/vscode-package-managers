import { readFile, writeFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const source = await readFile(new URL('../images/icon.svg', import.meta.url), 'utf8');
const renderer = new Resvg(source, {
  fitTo: { mode: 'width', value: 256 },
});

await writeFile(new URL('../images/icon.png', import.meta.url), renderer.render().asPng());
