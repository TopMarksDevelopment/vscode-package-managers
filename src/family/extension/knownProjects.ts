/** Said when the webview names a project the latest discovery does not have. */
export const STALE_PROJECT =
  'A selected project is no longer in the workspace. Refresh and try again.';

/**
 * The projects a change names, from the host's latest discovery, in discovery order. The webview
 * sends only URIs; if any is not one the host found, the view was out of date, so nothing is
 * changed and the user is told, rather than changing the projects that are left.
 */
export function knownProjects<Project extends { readonly uri: string }>(
  projects: readonly Project[],
  projectUris: readonly string[],
  showError: (message: string) => void,
): Project[] | undefined {
  const wanted = new Set(projectUris);
  const found = projects.filter((project) => wanted.has(project.uri));

  if (found.length !== wanted.size) {
    showError(STALE_PROJECT);
    return undefined;
  }

  return found;
}
