export interface RefreshSchedule {
  readonly dispose: () => void;
  /** `clearResponses` asks for every kept answer to be forgotten, and is not lost to a later change. */
  readonly schedule: (options?: { readonly clearResponses?: boolean }) => void;
}

/**
 * Runs one refresh after a burst of file changes has settled. A change that makes every answer stale
 * (`auth.json`, the global `config.json`) must not be dropped because a manifest changed a moment
 * later, so the request to forget answers is kept until the refresh that carries it has run.
 */
export function createRefreshSchedule(
  refresh: (options: { readonly clearResponses?: boolean }) => void,
  delayMs: number,
): RefreshSchedule {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let clearResponses = false;

  return {
    dispose: () => clearTimeout(timer),
    schedule: (options = {}) => {
      clearResponses ||= options.clearResponses === true;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const clear = clearResponses;
        clearResponses = false;
        refresh(clear ? { clearResponses: true } : {});
      }, delayMs);
    },
  };
}
