import type { Tool } from '../shared/model';

/** What a project shows of the tool it is managed with. */
export interface ToolSigns {
  /** `build-system.build-backend`, as written. */
  readonly buildBackend?: string;
  readonly hasPoetryLock: boolean;
  readonly hasPoetryTable: boolean;
  readonly hasUvLock: boolean;
  readonly hasUvTable: boolean;
  /** A uv workspace's root lists the project as a member. */
  readonly inUvWorkspace: boolean;
}

export type ToolChoice =
  { readonly reason: string; readonly tool?: undefined } | { readonly tool: Tool };

/**
 * Which tool a project's changes are made with. uv does not refuse a project that is Poetry's (seen:
 * `uv lock` in one wrote a `uv.lock` for an empty project), so the choice is made here, from what the
 * repository shows, and refused when that is not one tool: a lock decides; without one, a table of
 * the tool's own, membership of a uv workspace or the tool's build backend does.
 */
export function chooseTool(signs: ToolSigns): ToolChoice {
  if (signs.hasUvLock && signs.hasPoetryLock) {
    return {
      reason:
        'It has both a uv.lock and a poetry.lock, so either tool would leave the other’s lock out of date.',
    };
  }

  if (signs.hasUvLock) {
    return { tool: 'uv' };
  }

  if (signs.hasPoetryLock) {
    return { tool: 'poetry' };
  }

  const uv = signs.hasUvTable || signs.inUvWorkspace || signs.buildBackend === 'uv_build';
  const poetry =
    signs.hasPoetryTable ||
    signs.buildBackend === 'poetry.core.masonry.api' ||
    (signs.buildBackend?.startsWith('poetry.core.') ?? false);

  if (uv && poetry) {
    return { reason: 'It shows signs of both uv and Poetry, and no lock says which it uses.' };
  }

  return uv
    ? { tool: 'uv' }
    : poetry
      ? { tool: 'poetry' }
      : {
          reason:
            'It names no tool this view can run: there is no uv.lock or poetry.lock, and no [tool.uv] or [tool.poetry] table.',
        };
}
