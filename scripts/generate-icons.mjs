import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { Resvg } from '@resvg/resvg-js';

// Every Top Marks package manager shares one picture: an open package whose right face carries
// update and download arrows. Only the mark on the left face says which ecosystem it serves, so a
// new manager adds one entry to GLYPHS and nothing else.
//
// The Marketplace icon (`icon.png`) cuts the mark out of the face. The view icon is the same
// picture as outlines on a transparent background: VS Code colours it to match the Activity Bar.

const CODICONS = 'node_modules/@vscode/codicons/src/icons';

/** The path data of a 16×16 Codicon, so a mark can reuse VS Code's own drawing. */
function codiconPath(name) {
  const svg = readFileSync(path.join(CODICONS, `${name}.svg`), 'utf8');
  const match = /<path d="([^"]+)"/u.exec(svg);

  if (!match) {
    throw new Error(`Codicon ${name} has no single path.`);
  }

  return match[1];
}

// Marks are drawn flat, in the left face's own space: 83 wide, 137 tall, top edge at y = 0. FACE
// maps that space onto the face, shearing it along the package's sloping top edge.
const FACE = 'matrix(1 .518 0 1 45 83)';

/**
 * `mark(paint)` draws the mark in face space. The Marketplace icon cuts it out of the face (paint
 * is black, for a mask) and the view icon paints it with the outline gradient.
 *
 * NuGet's mark predates this generator and is kept exactly as drawn: three source nodes, the
 * smallest of which escapes the package's top-left corner in the face's own colour.
 */
const GLYPHS = {
  bug: {
    description: 'a bug on the left face',
    mark: (paint) =>
      `<path fill="${paint}" stroke="${paint}" stroke-width=".5" transform="translate(11 12) scale(3.8)" d="${codiconPath('bug')}"/>`,
  },
  cargo: {
    description: 'the letter R on the left face',
    mark: cargoMark,
  },
  composer: {
    description: 'the letter C on the left face',
    mark: composerMark,
  },
  dart: {
    description: 'the letter D on the left face',
    mark: dartMark,
  },
  go: {
    description: 'the letter G on the left face',
    mark: goMark,
  },
  javascript: {
    description: 'the letters JS on the left face',
    mark: javascriptMark,
  },
  maven: {
    description: 'the letter M on the left face',
    mark: mavenMark,
  },
  nuget: {
    description: 'three source nodes on the left face',
    legacy: true,
  },
  python: {
    description: 'the letter P on the left face',
    mark: pythonMark,
  },
};

function composerMark(paint) {
  return `<path fill="none" stroke="${paint}" stroke-linecap="round" stroke-linejoin="round" stroke-width="8" transform="translate(2 -8)" d="M62 32a24 24 0 1 0 0 40"/>`;
}

/** R for Rust, drawn with the C's stroke; Rust's own logo is a trademark, so it is not used. */
function cargoMark(paint) {
  return `<path fill="none" stroke="${paint}" stroke-linecap="round" stroke-linejoin="round" stroke-width="8" transform="translate(2 -8)" d="M28 74V30h15a12 12 0 0 1 0 24H28m16 0 16 20"/>`;
}

/** D drawn with the C's stroke; Dart's and Flutter's own logos are trademarks, so not used. */
function dartMark(paint) {
  return `<path fill="none" stroke="${paint}" stroke-linecap="round" stroke-linejoin="round" stroke-width="8" transform="translate(2 -8)" d="M28 74V30h12a22 22 0 0 1 0 44H28"/>`;
}

/** G drawn with the C's stroke and a bar; Go's own logo and gopher are trademarks, so not used. */
function goMark(paint) {
  return `<path fill="none" stroke="${paint}" stroke-linecap="round" stroke-linejoin="round" stroke-width="8" transform="translate(2 -8)" d="M62 32a24 24 0 1 0 0 40v-16h-14"/>`;
}

/** P drawn as the R without its leg; Python's own logo is a trademark, so it is not used. */
function pythonMark(paint) {
  return `<path fill="none" stroke="${paint}" stroke-linecap="round" stroke-linejoin="round" stroke-width="8" transform="translate(2 -8)" d="M28 74V30h15a12 12 0 0 1 0 24H28"/>`;
}

/** M drawn with the C's stroke; Maven's own feather is a trademark of the ASF, so it is not used. */
function mavenMark(paint) {
  return `<path fill="none" stroke="${paint}" stroke-linecap="round" stroke-linejoin="round" stroke-width="8" transform="translate(2 -8)" d="M20 74V30l19 28 19-28v44"/>`;
}

function javascriptMark(paint) {
  const stroke = `fill="none" stroke="${paint}" stroke-linecap="round" stroke-linejoin="round" stroke-width="8"`;

  return (
    '<g transform="translate(12 6) scale(.88)">' +
    `<path ${stroke} d="M27 20v30c0 9-5 14-13 14"/>` +
    `<path ${stroke} transform="translate(-6 0)" d="M71 27c-3-8-21-9-21 2 0 13 23 8 23 21 0 11-19 13-26 4"/>` +
    '</g>'
  );
}

const PALETTE = { dark: '#083b36', brand: '#0d6258', paper: '#f3f5ef', view: '#c5c5c5' };

const gradient = (id, from, to, attributes) =>
  `<linearGradient id="${id}" ${attributes} gradientUnits="userSpaceOnUse">` +
  `<stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient>`;

const fade = (id, attributes) =>
  gradient(id, PALETTE.view, PALETTE.view, attributes).replace(
    `<stop offset="1" stop-color="${PALETTE.view}"/>`,
    `<stop offset="1" stop-color="#fff" stop-opacity="0"/>`,
  );

// The package's right face: arrows cut out of a face that fades into the background.
const ARROWS =
  'M155.741 137.182 144.96 154.69c-1.211 3.088-1.338 4.044-.285 5.374 1.055 1.33 2.64 1.155 4.102-.558l5.987-9.632-1.307 40.993c.876 4.722 6.364 2.269 5.802-2.252l1.307-41.743 5.61 5.179c3.619 1.234 5.986-2.507 3.984-4.79l-9.604-10.804c-1.679-1.33-3.885-.843-4.815.725m28.517-16.973-1.307 39.18-6.833-7.196c-3.98-1.753-4.568 2.09-2.762 4.37l9.816 9.7c1.045 1.319 2.886 2.605 4.102-.495l10.968-23.133c.626-2.038-1.598-2.828-2.504-1.316l-8.753 15.94 1.307-37.555c.2-3.832-3.673-4.87-4.034.505';

const NUGET_FACE_CLIP =
  'M45 86.223h83V225H45Zm26.912 29.92a11.808 8.182 62.3 0 0-9.182-13.836 11.808 8.182 62.3 0 0-8.995 7.49 11.808 8.182 62.3 0 0 9.181 13.836 11.808 8.182 62.3 0 0 8.996-7.49m42.048 53.101a31.527 21.845 62.3 0 0-24.514-36.942 31.527 21.845 62.3 0 0-24.017 19.996 31.527 21.845 62.3 0 0 24.514 36.942 31.527 21.845 62.3 0 0 24.017-19.996';

const NUGET_VIEW_NODES =
  'M71.912 116.144a11.808 8.182 62.3 0 1-8.996 7.49 11.808 8.182 62.3 0 1-9.181-13.837 11.808 8.182 62.3 0 1 8.995-7.49 11.808 8.182 62.3 0 1 9.182 13.837m42.048 53.1a31.527 21.845 62.3 0 1-24.017 19.996 31.527 21.845 62.3 0 1-24.514-36.942 31.527 21.845 62.3 0 1 24.017-19.996 31.527 21.845 62.3 0 1 24.514 36.942';

const NUGET_ESCAPED_NODE_APP =
  'M47.955 83.29c.032 4.305-2.464 6.756-5.574 5.475s-5.658-5.81-5.69-10.115c-.031-4.305 2.464-6.756 5.574-5.475s5.658 5.81 5.69 10.115';
const NUGET_ESCAPED_NODE_VIEW =
  'M39.455 71.29c.032 4.305-2.464 6.756-5.574 5.475s-5.658-5.81-5.69-10.115c-.031-4.305 2.464-6.756 5.574-5.475s5.658 5.81 5.69 10.115';

function appIcon({ title, glyph }) {
  const { description, legacy, mark } = GLYPHS[glyph];
  const defs = [
    gradient(
      'e',
      PALETTE.paper,
      PALETTE.brand,
      'x1="158.846" x2="188.514" y1="117.199" y2="177.816"',
    ),
    gradient('g', PALETTE.paper, PALETTE.brand, 'x1="102.4" x2="73.599" y1="118.368" y2="184.772"'),
    gradient(
      'i',
      PALETTE.dark,
      PALETTE.brand,
      'x1="115.628" x2="115.628" y1="135.714" y2="164.946" gradientTransform="translate(13 37)"',
    ),
    gradient(
      'k',
      PALETTE.dark,
      PALETTE.brand,
      'x1="116.262" x2="116.262" y1="124.296" y2="168.75"',
    ),
    gradient(
      'j',
      PALETTE.dark,
      PALETTE.paper,
      'x1="15.992" x2="15.992" y1="19.308" y2="82.347" gradientTransform="translate(112 39)"',
    ),
  ].join('');
  const faceClip = legacy
    ? `<clipPath id="h" clipPathUnits="userSpaceOnUse"><path d="${NUGET_FACE_CLIP}"/></clipPath>`
    : `<mask id="h" maskUnits="userSpaceOnUse" x="0" y="0" width="256" height="256"><rect width="256" height="256" fill="#fff"/><g transform="${FACE}">${mark('#000')}</g></mask>`;
  const faceAttribute = legacy ? 'clip-path="url(#h)"' : 'mask="url(#h)"';
  const arrowClip = `<clipPath id="f" clipPathUnits="userSpaceOnUse"><path d="M121 78.745h99.055v146.756H121Z${ARROWS}"/></clipPath>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" aria-labelledby="title description" viewBox="0 0 256 256">
  <defs>${defs}${faceClip}${arrowClip}</defs>
  <title id="title">${title}</title>
  <desc id="description">An open package marked with ${description}, and update and download arrows on the right face.</desc>
  <rect width="256" height="256" fill="${PALETTE.brand}" rx="16"/>
  <path fill="${PALETTE.paper}" d="m45 83 83-43 83 43-83 43z"/>
  <path fill="url(#e)" d="m126 220.5 89.055-1V83.744L126 129Z" clip-path="url(#f)"/>
  <path fill="url(#g)" d="M50 91.223V220h73v-90.967z" ${faceAttribute}/>
  <path fill="none" stroke="url(#i)" stroke-linejoin="round" stroke-width="10" d="M128 220v-94"/>
  <path fill="none" stroke="url(#j)" stroke-linejoin="round" stroke-width="10" d="M127.385 43.154v80.607"/>
  <path fill="none" stroke="url(#k)" stroke-linejoin="round" stroke-width="10" d="m128 40 83 43-83 43-83-43ZM45 220V83m166 137V83"/>${legacy ? `\n  <path fill="${PALETTE.paper}" d="${NUGET_ESCAPED_NODE_APP}"/>` : ''}
</svg>
`;
}

function viewIcon({ title, glyph }) {
  const { description, legacy, mark } = GLYPHS[glyph];
  const face = legacy
    ? `<path fill="url(#g)" d="${NUGET_VIEW_NODES}"/>`
    : `<g transform="${FACE}">${mark('url(#f2)')}</g>`;
  const faceFade = fade('f2', 'x1="0" x2="0" y1="30" y2="140"');

  return `<svg xmlns="http://www.w3.org/2000/svg" aria-labelledby="title description" viewBox="0 0 256 256">
  <defs>
    ${fade('f', 'x1="171.157" x2="170.407" y1="127.766" y2="190.157"')}
    ${fade('g', 'x1="83.848" x2="83.848" y1="116.046" y2="199.273"')}
    ${fade('h', 'x1="115.628" x2="115.628" y1="135.714" y2="164.946" gradientTransform="translate(13 37)"')}
    ${fade('i', 'x1="15.992" x2="15.992" y1="19.308" y2="74.347" gradientTransform="translate(112 39)"')}
    ${fade('j', 'x1="116.262" x2="116.262" y1="132.296" y2="168.75"')}
    ${faceFade}
  </defs>
  <title id="title">${title}</title>
  <desc id="description">An open package marked with ${description}, and update and download arrows on the right face.</desc>
  <path fill="url(#f)" d="${ARROWS}" display="block" overflow="visible"/>
  ${face}
  <path fill="none" stroke="url(#h)" stroke-linejoin="round" stroke-width="10" d="M128 220v-94"/>
  <path fill="none" stroke="url(#i)" stroke-linejoin="round" stroke-width="10" d="M127.385 43.154v70.607"/>
  <path fill="none" stroke="url(#j)" stroke-linejoin="round" stroke-width="10" d="m128 40 83 43-83 43-83-43ZM45 220V83m166 137V83"/>${legacy ? `\n  <path fill="${PALETTE.view}" d="${NUGET_ESCAPED_NODE_VIEW}"/>` : ''}
</svg>
`;
}

const EXTENSIONS = [
  { directory: 'nuget-package-manager', glyph: 'nuget', title: 'Top Marks NuGet Package Manager' },
  {
    directory: 'javascript-package-manager',
    glyph: 'javascript',
    title: 'Top Marks JavaScript Package Manager',
  },
  {
    directory: 'composer-package-manager',
    glyph: 'composer',
    title: 'Top Marks Composer Package Manager',
  },
  {
    directory: 'cargo-package-manager',
    glyph: 'cargo',
    title: 'Top Marks Cargo Package Manager',
  },
  { directory: 'go-package-manager', glyph: 'go', title: 'Top Marks Go Package Manager' },
  {
    directory: 'python-package-manager',
    glyph: 'python',
    title: 'Top Marks Python Package Manager',
  },
  {
    directory: 'maven-package-manager',
    glyph: 'maven',
    title: 'Top Marks Maven Package Manager',
  },
  { directory: 'dart-package-manager', glyph: 'dart', title: 'Top Marks Dart Package Manager' },
  { directory: 'package-manager-container', glyph: 'bug', title: 'Top Marks Package Managers' },
];

/**
 * The view icon is drawn small in a 16-22px slot, so it is cropped to what is actually visible
 * (the edges fade out, so geometry alone would leave a margin) and scaled to fill it. The
 * Marketplace icon keeps its margin: it sits on a rounded tile.
 */
function cropToContent(svg) {
  const size = 1024;
  const { width, height, pixels } = (() => {
    const image = new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render();
    return { height: image.height, pixels: image.pixels, width: image.width };
  })();
  let [left, top, right, bottom] = [width, height, 0, 0];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if ((pixels[(y * width + x) * 4 + 3] ?? 0) > 24) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
  }

  const scale = 256 / width;
  const side = Math.max(right - left, bottom - top) * scale + 2;
  const x = ((left + right) / 2) * scale - side / 2;
  const y = ((top + bottom) / 2) * scale - side / 2;

  return svg.replace(
    'viewBox="0 0 256 256"',
    `viewBox="${x.toFixed(1)} ${y.toFixed(1)} ${side.toFixed(1)} ${side.toFixed(1)}"`,
  );
}

for (const extension of EXTENSIONS) {
  const folder = path.join('extensions', extension.directory);
  const marketplace = appIcon(extension);

  writeFileSync(path.join(folder, 'view-icon.svg'), cropToContent(viewIcon(extension)));
  writeFileSync(
    path.join(folder, 'icon.png'),
    new Resvg(marketplace, { fitTo: { mode: 'width', value: 256 } }).render().asPng(),
  );
}
