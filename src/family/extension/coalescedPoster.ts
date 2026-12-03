const DEFAULT_DELAY_MS = 150;

export interface CoalescedPoster {
  dispose(): void;
  /** Posts at once, and drops a post that was waiting, because this one carries the latest state. */
  now(): Promise<void>;
  /** Posts after a short pause unless one is already waiting, so a burst of changes is one post. */
  schedule(): void;
}

/**
 * Lookups complete one package at a time and each completion changes the state the view shows.
 * Posting every one would make the webview re-render for every package, so completions are
 * coalesced into one post per pause, while a post that must happen now cancels the pending one.
 */
export function createCoalescedPoster(
  post: () => Promise<void>,
  delayMs = DEFAULT_DELAY_MS,
): CoalescedPoster {
  let timer: ReturnType<typeof setTimeout> | undefined;

  // A throw from building the state becomes a rejection, as it did when each provider posted itself.
  const send = async (): Promise<void> => {
    await post();
  };
  const cancel = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };

  return {
    dispose: cancel,
    now: () => {
      cancel();
      return send();
    },
    schedule: () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        void send();
      }, delayMs);
    },
  };
}
