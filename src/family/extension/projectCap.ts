/**
 * More project files of one kind than any real repository has. Every manager reads at most this
 * many, the first by path, and says so past it; a repository chooses how many it holds, and each
 * file read can mean requests.
 */
export const MAX_PROJECTS = 1000;

/**
 * How many project files a manager's search asks for: one more than is read, so a repository past
 * the cap is noticed and said, rather than cut silently.
 */
export const PROJECT_SEARCH_LIMIT = MAX_PROJECTS + 1;

export interface CapOptions<T> {
  /** Names the files in the warning, such as `package.json files`. */
  readonly kind: string;
  /** The path a file is listed by; the files read are the first by it. */
  readonly pathOf: (file: T) => string;
  /**
   * Past the cap, read none of the files rather than the first ones, and say this is why: for a
   * manager that cannot read any project right without every file, such as Cargo, where a file past
   * the cap could be another's workspace root.
   */
  readonly noneWhenOver?: string;
}

export interface CappedProjects<T> {
  /** The files read, the first `MAX_PROJECTS` by path, in path order. */
  readonly read: readonly T[];
  /** What the view says when files were left out, or undefined when none were. */
  readonly warning: string | undefined;
}

/** Keeps the first `MAX_PROJECTS` of `files` by path, or none past the cap with `noneWhenOver`. */
export function capProjects<T>(files: readonly T[], options: CapOptions<T>): CappedProjects<T> {
  const sorted = [...files].sort((left, right) =>
    options.pathOf(left).localeCompare(options.pathOf(right)),
  );

  if (sorted.length <= MAX_PROJECTS) {
    return { read: sorted, warning: undefined };
  }

  const over = `The workspace has more than ${String(MAX_PROJECTS)} ${options.kind}`;

  return options.noneWhenOver === undefined
    ? {
        read: sorted.slice(0, MAX_PROJECTS),
        warning: `${over}; only the first ${String(MAX_PROJECTS)} are read.`,
      }
    : {
        read: [],
        warning: `${over}, so none is listed: ${options.noneWhenOver} Open a smaller folder.`,
      };
}
