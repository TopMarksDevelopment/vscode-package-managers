/**
 * The most projects one bulk change may name. Each manager's message validator refuses a longer
 * list, and the webview says so instead of sending one (`scopeUris` in `webview/shell.ts`).
 */
export const MAX_SCOPED_PROJECTS = 1000;

/** Why a bulk change is not offered when no project is picked in a workspace past the limit. */
export const TOO_MANY_PROJECTS = `A change from this list can name at most ${MAX_SCOPED_PROJECTS.toLocaleString('en-GB')} projects. Pick a project to change it.`;
