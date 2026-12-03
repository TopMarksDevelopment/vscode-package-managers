/** The subset of `vscode.Memento` the startup checks use, so they run in unit tests without VS Code. */
export interface KeyValueState {
  get(key: string): unknown;
  update(key: string, value: unknown): PromiseLike<void>;
}

/**
 * Stores the keys announced so far and reports whether any is new. Replacing the stored set with the
 * current one means a key that disappears and later returns is announced again.
 */
export async function recordAnnouncements(
  state: KeyValueState,
  stateKey: string,
  current: readonly string[],
): Promise<boolean> {
  const stored = state.get(stateKey);
  const announced = new Set(
    Array.isArray(stored) ? stored.filter((key): key is string => typeof key === 'string') : [],
  );
  await state.update(stateKey, current);
  return current.some((key) => !announced.has(key));
}
