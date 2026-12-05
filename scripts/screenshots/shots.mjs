// Every screenshot the documentation uses: what to open, what to click and what to keep. Paths are
// from the repository root. Images an extension's README shows sit in that extension's `images/`,
// which its `files` list leaves out of the VSIX; vsce points the Marketplace page at GitHub.

/**
 * @typedef {object} Manager
 * @property {string} folder the folder under `extensions/`
 * @property {string} title the view's name, as its commands are prefixed in the command palette
 * @property {string} id the extension's identifier, which its webview's address carries
 *
 * @typedef {object} Shot
 * @property {string} file
 * @property {string[]} extensions folders under `extensions/` to load besides the container
 * @property {string} workspace the folder under `demo-workspaces/` to open
 * @property {Manager} [manager] the manager whose view to expand
 * @property {string} [tab] the tab to choose, by its label
 * @property {string} [select] the package whose details to open, by its name
 * @property {string} [expand] a closed disclosure to open, by text it holds
 * @property {string} [open] a file to open in the editor, by its path in the workspace
 * @property {boolean} [highlightContainer] outline the Top Marks icon in the Activity Bar
 * @property {{ width: number, height: number }} window in screen pixels before the zoom
 * @property {number} sidebarWidth in CSS pixels, after the zoom
 * @property {{ area: 'sidebar' | 'window', bottom?: 'lastViewHeader' }} crop
 */

/** @param {string} name @param {string} title @returns {Manager} */
const manager = (name, title) => ({
  folder: `${name}-package-manager`,
  id: `TopMarksDevelopment.top-marks-${name}-package-manager`,
  title,
});

const MANAGERS = {
  cargo: manager('cargo', 'Cargo Package Manager'),
  composer: manager('composer', 'Composer Package Manager'),
  dart: manager('dart', 'Dart Package Manager'),
  go: manager('go', 'Go Package Manager'),
  javascript: manager('javascript', 'JavaScript Package Manager'),
  maven: manager('maven', 'Maven Package Manager'),
  nuget: manager('nuget', 'NuGet Package Manager'),
  python: manager('python', 'Python Package Manager'),
};
const ALL = Object.values(MANAGERS).map(({ folder }) => folder);
const SIDEBAR = {
  crop: { area: 'sidebar' },
  sidebarWidth: 520,
  window: { height: 900, width: 1200 },
};

/**
 * Two shots of one manager on its own: the Updates tab, and the details of a package with an
 * advisory (or, where the demo has none, of an outdated one).
 *
 * @param {keyof typeof MANAGERS} name
 * @param {string} select
 * @param {string} [detailsTab]
 * @returns {Shot[]}
 */
function managerShots(name, select, detailsTab = 'Vulnerable') {
  const target = MANAGERS[name];
  const common = { ...SIDEBAR, extensions: [target.folder], manager: target, workspace: name };
  return [
    { ...common, file: `extensions/${target.folder}/images/updates.png`, tab: 'Updates' },
    {
      ...common,
      file: `extensions/${target.folder}/images/details.png`,
      select,
      tab: detailsTab,
      // The advisories behind their disclosure, where the package has any.
      ...(detailsTab === 'Vulnerable' ? { expand: 'known vulnerabilit' } : {}),
    },
  ];
}

/** @type {Shot[]} */
export const SHOTS = [
  {
    // The whole suite in one workspace, for the repository README.
    crop: { area: 'window' },
    extensions: ALL,
    file: 'docs/images/suite-overview.png',
    manager: MANAGERS.javascript,
    open: 'javascript/web-shop/package.json',
    sidebarWidth: 520,
    tab: 'Updates',
    window: { height: 860, width: 1400 },
    workspace: '.',
  },
  {
    // Where to click, for getting started and the container's own README.
    crop: { area: 'sidebar', bottom: 'lastViewHeader' },
    extensions: ALL,
    file: 'extensions/package-manager-container/images/where-to-click.png',
    highlightContainer: true,
    sidebarWidth: 420,
    window: { height: 900, width: 1200 },
    workspace: '.',
  },
  ...managerShots('javascript', 'lodash'),
  ...managerShots('nuget', 'Newtonsoft.Json'),
  ...managerShots('composer', 'guzzlehttp/guzzle'),
  ...managerShots('cargo', 'tokio'),
  ...managerShots('go', 'github.com/gin-gonic/gin'),
  ...managerShots('python', 'Django'),
  ...managerShots('maven', 'log4j-core'),
  ...managerShots('dart', 'http', 'Updates'),
];
