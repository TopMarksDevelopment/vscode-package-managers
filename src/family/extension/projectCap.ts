/**
 * More project files of one kind than any real repository has. A manager's search asks for one
 * more, so a repository past the cap is noticed and said, rather than cut silently.
 */
export const MAX_PROJECTS = 1000;

export interface CappedProjects<T> {
  /** The first `MAX_PROJECTS` of the files, in the order given. */
  readonly read: readonly T[];
  /** What the view says when files were left out, or undefined when none were. */
  readonly warning: string | undefined;
}

/**
 * Keeps the first `MAX_PROJECTS` of `files`, which the caller has put in the order it lists them.
 * `kind` names the files in the warning, such as `package.json files`.
 */
export function capProjects<T>(files: readonly T[], kind: string): CappedProjects<T> {
  return {
    read: files.slice(0, MAX_PROJECTS),
    warning:
      files.length > MAX_PROJECTS
        ? `The workspace has more than ${String(MAX_PROJECTS)} ${kind}; only the first ${String(MAX_PROJECTS)} are read.`
        : undefined,
  };
}
