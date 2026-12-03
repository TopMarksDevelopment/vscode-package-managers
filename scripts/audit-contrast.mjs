// Contrast and vertical-space audit of the managers' real webviews, in the real VS Code themes.
//
//   npm run audit:contrast                      collect for every manager and theme, then report
//   npm run audit:contrast -- --from <folder>   report on data collected earlier
//   npm run audit:contrast -- --managers composer --themes "Dark+,Light+"
//
// Collecting opens VS Code once per theme and manager (it needs a display, as `npm test` does):
// scripts/contrast/host renders the built bundle at a sidebar's width from fixtures, and the page
// reports what the browser resolved. The arithmetic and the verdicts are here, in Node, and use the
// tested WCAG module. Build first (`npm run compile`): the bundles are what is measured.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { runTests } from '@vscode/test-electron';

import { sortUndrawn } from '../src/family/test/support/undrawn.ts';
import { composite, contrastRatio, judge, parseColor } from '../src/family/test/support/wcag.ts';

const THEMES = [
  'Dark 2026',
  'Light 2026',
  'Dark Modern',
  'Light Modern',
  'Dark+',
  'Light+',
  'Default High Contrast',
  'Default High Contrast Light',
];
const MANAGERS = ['cargo', 'composer', 'dart', 'go', 'javascript', 'maven', 'nuget', 'python'];

const argument = (name) => {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
};
const themes = argument('themes')?.split(',') ?? THEMES;
const managers = argument('managers')?.split(',') ?? MANAGERS;
const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/gu, '-');

/** A Windows build `npm test` already downloaded; elsewhere, or before one, test-electron fetches its own. */
function installedVsCode() {
  const root = path.resolve('.vscode-test');

  if (!existsSync(root)) {
    return undefined;
  }

  const newest = readdirSync(root)
    .filter((name) => name.startsWith('vscode-win32'))
    .sort()
    .at(-1);

  return newest ? path.join(root, newest, 'Code.exe') : undefined;
}

/**
 * Started from a terminal inside VS Code, the environment says "run as Node" and names the parent's
 * instance, which would turn the new window into a command-line call; it must start clean.
 */
function withoutParentVsCode() {
  for (const name of Object.keys(process.env)) {
    if (name === 'ELECTRON_RUN_AS_NODE' || name.startsWith('VSCODE_')) {
      Reflect.deleteProperty(process.env, name);
    }
  }
}

async function collect(folder) {
  mkdirSync(folder, { recursive: true });
  withoutParentVsCode();

  for (const manager of managers) {
    for (const theme of themes) {
      const userData = mkdtempSync(path.join(tmpdir(), 'contrast-user-'));
      mkdirSync(path.join(userData, 'User'));
      writeFileSync(
        path.join(userData, 'User', 'settings.json'),
        JSON.stringify({
          'window.autoDetectColorScheme': false,
          'workbench.colorTheme': theme,
          'workbench.startupEditor': 'none',
          'workbench.enableExperiments': false,
          'telemetry.telemetryLevel': 'off',
        }),
      );
      const out = path.join(folder, `${manager}--${slug(theme)}.json`);

      console.log(`collecting ${manager} in ${theme}`);
      await runTests({
        extensionDevelopmentPath: path.resolve('scripts/contrast/host'),
        extensionTestsEnv: {
          CONTRAST_MANAGER: manager,
          CONTRAST_MEDIA: path.resolve(`extensions/${manager}-package-manager/media`),
          CONTRAST_OUT: out,
        },
        extensionTestsPath: path.resolve('scripts/contrast/host/run.cjs'),
        launchArgs: [
          `--user-data-dir=${userData}`,
          `--extensions-dir=${mkdtempSync(path.join(tmpdir(), 'contrast-ext-'))}`,
          '--disable-workspace-trust',
          '--skip-welcome',
          '--skip-release-notes',
        ],
        ...(installedVsCode() ? { vscodeExecutablePath: installedVsCode() } : {}),
      });
      writeFileSync(out.replace(/\.json$/u, '.theme'), theme);
    }
  }
}

/** The colour the eye gets: the layers behind, composited from the outermost in. */
function backdrop(layers, base) {
  let colour = base;

  for (const layer of [...layers].reverse()) {
    const parsed = parseColor(layer.color);

    if (parsed) {
      colour = composite({ ...parsed, a: parsed.a * layer.opacity }, colour);
    }
  }

  return colour;
}

/**
 * What a control's edge or fill has to be told apart from. Text fields, selects and checkboxes are
 * found by their boundary (1.4.11); a button carries a text label, so its fill is advice only.
 */
function controlClass(record) {
  if (record.path.includes('source-status')) {
    return 'status dot';
  }

  if (record.tag === 'select' || record.tag === 'input' || record.path.endsWith('label.search')) {
    return 'boundary';
  }

  return record.tag === 'button' &&
    !record.path.includes('row-main') &&
    !record.path.includes('tab') &&
    !record.path.includes('icon-button') &&
    // Joined to a labelled button of the same fill, and named by its chevron, whose own contrast is measured.
    !record.path.includes('split-more')
    ? 'button'
    : undefined;
}

function analyse(file) {
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const tokens = data.tokens;
  const base = parseColor(tokens['--vscode-sideBar-background'] ?? '#ffffff');
  const findings = [];

  for (const scenario of data.results) {
    if (scenario.missing) {
      findings.push({ missing: scenario.missing, scenario: scenario.scenario });
    }

    for (const record of scenario.records ?? []) {
      const foreground = parseColor(record.color);

      if (!foreground || record.decorative) {
        continue;
      }

      const background = backdrop(record.layers, base);
      const effective = composite({ ...foreground, a: foreground.a * record.opacity }, background);

      if (record.kind === 'text' || record.kind === 'icon') {
        const ratio = contrastRatio(effective, background);

        findings.push({
          ...record,
          background,
          effective,
          ratio,
          scenario: scenario.scenario,
          verdict: judge(
            ratio,
            record.kind === 'text' ? 'text' : 'component',
            record.fontSize,
            record.fontWeight,
          ),
        });
      } else if (record.kind === 'control' && controlClass(record)) {
        const parent = backdrop(record.layers.slice(1), base);
        const edge = record.border ? parseColor(record.border) : undefined;
        const fill = record.layers[0] ? parseColor(record.layers[0].color) : undefined;
        const edgeRatio = edge ? contrastRatio(composite(edge, parent), parent) : 1;
        const fillRatio = fill
          ? contrastRatio(composite({ ...fill, a: fill.a * record.opacity }, parent), parent)
          : 1;
        const ratio = Math.max(edgeRatio, fillRatio);

        findings.push({
          ...record,
          control: controlClass(record),
          edgeRatio,
          fillRatio,
          ratio,
          scenario: scenario.scenario,
          verdict: judge(ratio, 'component'),
        });
      }
    }
  }

  const focus = parseColor(tokens['--vscode-focusBorder'] ?? '');

  if (focus) {
    const ratio = contrastRatio(composite(focus, base), base);

    findings.push({
      kind: 'control',
      control: 'boundary',
      path: 'focus indicator: the :focus-visible outline against the page',
      ratio,
      scenario: 'all',
      text: '',
      verdict: judge(ratio, 'component'),
    });
  }

  return { data, findings };
}

/**
 * One row per element and look, one column per theme. A row shows only when some theme misses the
 * enhanced level (text) or the component level, so what is fine stays out of the way.
 */
function matrix(analysed, themeNames) {
  const rows = new Map();

  for (const { findings, theme } of analysed) {
    for (const finding of findings.filter(
      (entry) => entry.ratio !== undefined && !entry.disabled,
    )) {
      // The same kind of element says the same thing wherever it is drawn, so rows are by element.
      const key = `${finding.kind === 'icon' ? 'icon' : (finding.control ?? 'text')}|${finding.type ?? ''}|${finding.path.split(' > ').slice(-2).join(' > ')}`;
      const row = rows.get(key) ?? { cells: new Map(), finding, scenarios: new Set() };
      const worst = row.cells.get(theme);

      if (!worst || finding.ratio < worst.ratio) {
        row.cells.set(theme, finding);
      }

      row.scenarios.add(finding.scenario);
      rows.set(key, row);
    }
  }

  const mark = (finding) =>
    !finding.verdict.aa ? 'FAIL' : finding.verdict.aaa === false ? 'AA' : 'ok';
  const lines = [
    `| What | Where | ${themeNames.join(' | ')} |`,
    `| --- | --- | ${themeNames.map(() => '---').join(' | ')} |`,
  ];
  const sorted = [...rows.values()]
    .filter((row) => [...row.cells.values()].some((cell) => mark(cell) !== 'ok'))
    .sort(
      (a, b) =>
        Math.min(...[...a.cells.values()].map((cell) => cell.ratio)) -
        Math.min(...[...b.cells.values()].map((cell) => cell.ratio)),
    );

  for (const row of sorted) {
    const { finding } = row;
    const what = `${finding.control ?? finding.kind}${finding.text ? ` e.g. "${finding.text.slice(0, 28)}"` : ''}`;

    lines.push(
      `| ${what} | \`${finding.path}\` (${[...row.scenarios].slice(0, 2).join('; ')}) | ${themeNames
        .map((theme) => {
          const cell = row.cells.get(theme);
          return cell ? `${cell.ratio.toFixed(2)} ${mark(cell)}` : '';
        })
        .join(' | ')} |`,
    );
  }

  return { lines, rows: sorted.length, total: rows.size };
}

function report(folder) {
  let failures = 0;
  let unreduced = 0;
  let unexplained = 0;
  const files = readdirSync(folder).filter((name) => name.endsWith('.json'));
  const out = [];

  for (const manager of [...new Set(files.map((name) => name.split('--')[0]))]) {
    const analysed = files
      .filter((name) => name.startsWith(`${manager}--`))
      .sort()
      .map((name) => ({
        ...analyse(path.join(folder, name)),
        theme: readFileSync(path.join(folder, name.replace(/\.json$/u, '.theme')), 'utf8'),
      }));
    analysed.sort((a, b) => THEMES.indexOf(a.theme) - THEMES.indexOf(b.theme));
    const names = analysed.map((entry) => entry.theme);
    const table = matrix(analysed, names);

    out.push(
      `\n## ${manager}: ${table.rows} of ${table.total} distinct elements miss a level in some theme\n`,
      'Cells are the contrast ratio and its verdict: FAIL is under AA (4.5:1 text, 3:1 large text and components),',
      'AA is under AAA for text (7:1) and ok meets everything that applies. Disabled controls are excluded.\n',
      ...table.lines,
    );

    const first = analysed[0];

    for (const entry of analysed) {
      if (entry.data.errors?.length > 0) {
        out.push(`
**The page threw in ${entry.theme}: ${entry.data.errors.join('; ')}**`);
      }
    }

    out.push(`\n### Space at ${first?.data.frameWidth}px wide, px, in ${first?.theme}\n`);

    for (const scenario of first?.data.results ?? []) {
      if (scenario.missing) {
        out.push(`- ${scenario.scenario}: step "${scenario.missing}" found nothing to click`);
      } else if (scenario.chromeHeight !== undefined) {
        out.push(
          `- ${scenario.scenario}: above the content ${scenario.chromeHeight}; ` +
            Object.entries(scenario.regions)
              .filter(([key, value]) => key !== 'toolbarTop' && value.length > 0)
              .map(([key, value]) => `${key} ${value.join('+')}`)
              .join(', '),
        );
      }
    }

    out.push('\n### Motion, in each theme: what still moves\n');

    for (const entry of analysed) {
      const moving = (entry.data.results ?? []).filter((scenario) => scenario.animated?.length > 0);
      const stillMoving = moving.filter((scenario) => scenario.reducedMotion);

      unreduced += stillMoving.length;
      out.push(
        `- ${entry.theme}: ${moving.length - stillMoving.length} scenarios move; ${stillMoving.length} still move with reduced motion`,
      );

      for (const scenario of stillMoving) {
        out.push(`  - ${scenario.scenario}: ${scenario.animated.join(', ')}`);
      }
    }

    const undrawn = sortUndrawn(
      first?.data.allSelectors ?? [],
      first?.data.unmatched ?? [],
      first?.data.notDrawn ?? {},
    );

    out.push(
      `\nColour rules no scenario drew, and no reason given: ${undrawn.unexplained.join('  ') || 'none'}`,
    );

    if (undrawn.stale.length > 0) {
      out.push(
        `\nReasons that no longer apply (drawn now, or not in the stylesheet): ${undrawn.stale.join('  ')}`,
      );
    }

    if (undrawn.explained.length > 0) {
      out.push('\nColour rules no scenario draws, and why:\n');

      for (const [selector, reason] of undrawn.explained) {
        out.push(`- \`${selector}\`: ${reason}`);
      }
    }

    unexplained += undrawn.unexplained.length + undrawn.stale.length;
    out.push('\n### Elements under AA, by theme\n');

    for (const entry of analysed) {
      const failing = entry.findings.filter(
        (finding) => finding.ratio !== undefined && !finding.disabled && !finding.verdict.aa,
      );

      failures += failing.length;
      out.push(`- ${entry.theme}: ${failing.length}`);
    }
  }

  const text = `# Contrast and space audit\n${out.join('\n')}\n`;
  writeFileSync(path.join(folder, 'report.md'), text);
  console.log(text);

  // A run that leaves something under AA, or a rule with no scenario and no reason, is not a pass.
  if (failures > 0 || unreduced > 0 || unexplained > 0) {
    console.log(
      `\nNot clean: ${failures} under AA, ${unreduced} still moving with reduced motion, ${unexplained} undrawn rules without a reason.`,
    );
    process.exitCode = 1;
  }
}

const from = argument('from');
const folder = from ?? mkdtempSync(path.join(tmpdir(), 'contrast-audit-'));

if (!from) {
  await collect(folder);
}

report(folder);
console.log(`\nData and report: ${folder}`);
