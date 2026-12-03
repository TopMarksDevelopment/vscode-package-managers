/** Whether a change can be made now and, when it cannot, the one reason to show for it. */
export interface ChangeState {
  /** The reason is a change that is running, which the progress notice already says on screen. */
  readonly busy?: boolean;
  readonly reason?: string | undefined;
  readonly writable: boolean;
}

/**
 * What a disabled button's tooltip may say about changes being unavailable: only a reason the view
 * shows in text as well. A change that is running is shown as a progress notice, and the sentence
 * that waiting is needed would be said on hover alone.
 */
export function titleReason(change: ChangeState): string | undefined {
  return change.busy ? undefined : change.reason;
}
