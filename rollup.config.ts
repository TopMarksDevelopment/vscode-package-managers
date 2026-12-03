import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

import commonjs from '@rollup/plugin-commonjs';
import { nodeResolve } from '@rollup/plugin-node-resolve';
import terser from '@rollup/plugin-terser';
import typescript from '@rollup/plugin-typescript';
import type { Plugin, RollupOptions } from 'rollup';

/** Every extension here has the same layout; each one is built into its own folder. */
const EXTENSIONS = [
  'nuget-package-manager',
  'javascript-package-manager',
  'composer-package-manager',
  'cargo-package-manager',
  'go-package-manager',
  'python-package-manager',
  'maven-package-manager',
  'dart-package-manager',
] as const;

/** The webview uses VS Code's own icon font, shipped beside the bundle with its CC BY licence. */
function copyCodicons(destination: string): Plugin {
  return {
    name: 'copy-codicons',
    async writeBundle() {
      await mkdir(path.join(destination, 'codicons'), { recursive: true });
      await Promise.all(
        ['dist/codicon.css', 'dist/codicon.ttf', 'LICENSE'].map((file) =>
          copyFile(
            path.join('node_modules/@vscode/codicons', file),
            path.join(destination, 'codicons', path.basename(file)),
          ),
        ),
      );
    },
  };
}

/** Every manager's view shares one stylesheet, so the extensions look alike by construction. */
function copyStylesheet(destination: string): Plugin {
  return {
    name: 'copy-stylesheet',
    async writeBundle() {
      await copyFile('src/family/media/main.css', path.join(destination, 'main.css'));
    },
  };
}

/** semver's classes import each other; the cycle is internal to the library and harmless. */
const ignoreDependencyCycles: RollupOptions['onwarn'] = (warning, warn) => {
  if (
    warning.code !== 'CIRCULAR_DEPENDENCY' ||
    !warning.ids?.every((id) => id.includes('node_modules'))
  ) {
    warn(warning);
  }
};

function bundlesFor(name: (typeof EXTENSIONS)[number]): RollupOptions[] {
  const root = `extensions/${name}`;

  const extension: RollupOptions = {
    input: `${root}/src/extension.ts`,
    external: ['vscode'],
    onwarn: ignoreDependencyCycles,
    output: {
      file: `${root}/out/extension.js`,
      format: 'cjs',
      sourcemap: true,
    },
    plugins: [
      nodeResolve({ preferBuiltins: true }),
      commonjs(),
      typescript({ tsconfig: `${root}/tsconfig.extension.json` }),
      terser({ format: { comments: false } }),
    ],
  };

  const webview: RollupOptions = {
    input: `${root}/src/webview/main.ts`,
    output: {
      file: `${root}/media/main.js`,
      format: 'iife',
      sourcemap: true,
    },
    plugins: [
      nodeResolve({ browser: true }),
      typescript({ tsconfig: `${root}/tsconfig.webview.json` }),
      terser({ format: { comments: false } }),
      copyCodicons(`${root}/media`),
      copyStylesheet(`${root}/media`),
    ],
  };

  return [extension, webview];
}

export default EXTENSIONS.flatMap(bundlesFor);
