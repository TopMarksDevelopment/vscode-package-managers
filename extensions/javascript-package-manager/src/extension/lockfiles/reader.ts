/** What a lockfile says about the direct dependencies of one project. */
export interface LockfileReader {
  /**
   * The version the lockfile installed for a direct dependency, or nothing when it does not say.
   * `projectPath` is the project's folder relative to the lockfile's, in POSIX form and empty for
   * the lockfile's own folder; `range` is what the project's `package.json` asks for, which Yarn
   * keys its entries by and which pnpm uses to leave out an entry made for another range.
   */
  resolve(projectPath: string, name: string, range: string): string | undefined;
}
