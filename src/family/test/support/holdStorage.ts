import type { HoldStorage } from '../../extension/holds';
import { HoldStore } from '../../extension/holds';

/** Workspace storage in memory, as VS Code's `Memento` keeps it. */
export function memoryHoldStorage(): HoldStorage {
  const values = new Map<string, unknown>();

  return {
    get: <T>(key: string, fallback: T): T => (values.has(key) ? (values.get(key) as T) : fallback),
    update: (key: string, value: unknown) => {
      values.set(key, value);
      return Promise.resolve();
    },
  };
}

/** A store with the given holds set, as the host's `setHold` leaves it. */
export async function storeHolding(
  canonical: (name: string) => string,
  name: string,
  projectUris: readonly string[],
): Promise<HoldStore> {
  const store = new HoldStore(memoryHoldStorage(), canonical);
  await store.set(projectUris, name, true);
  return store;
}
