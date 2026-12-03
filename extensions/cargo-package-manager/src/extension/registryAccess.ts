import type { ProjectSummary } from '../shared/model';
import type { CargoConfiguration } from './config';
import type { CratesIo, IndexVersion } from './cratesIo';
import { splitLookupKey } from './lookupKey';
import { envNameOf } from './sources';

/** Makes the client for a registry's index: the address, how to name it, and where its token is. */
export type CreateRegistryIndex = (
  base: string,
  label: string,
  token: () => string | undefined,
  tokenHint: string,
  /** Whether the registry is asked without the token it would have had, before trust. */
  withheld: () => boolean,
) => CratesIo;

/**
 * Asks the registries that dependencies name. The address of each is held by the configuration,
 * which hands it back for an id; the token of each is read once per refresh and held here, as a
 * function's result and nowhere else, so it is in no state, row, message or log. A key says which
 * registry a lookup is for (`lookupKey`), and crates.io's is asked through `cratesIo`.
 */
export class RegistryAccess {
  readonly #clients = new Map<string, CratesIo>();
  #configuration: CargoConfiguration | undefined;
  readonly #tokens = new Map<string, string>();
  readonly #withheld = new Set<string>();

  public constructor(
    private readonly cratesIo: () => CratesIo,
    private readonly create: CreateRegistryIndex,
  ) {}

  /**
   * Takes a fresh reading of the configuration and the projects, and reads the token of each
   * registry they name: the environment variable Cargo reads, else the user's own configuration, and
   * only for a registry that configuration declares (`CargoConfiguration.tokenFor`), in a trusted
   * workspace. Before trust, a registry that would have had one is marked as asked without it.
   */
  public async update(
    configuration: CargoConfiguration,
    projects: readonly ProjectSummary[],
    environment: NodeJS.ProcessEnv,
    directoryOf: (project: ProjectSummary) => string,
  ): Promise<void> {
    this.#configuration = configuration;
    this.#tokens.clear();
    this.#withheld.clear();

    for (const project of projects) {
      for (const entry of project.packages) {
        if (entry.registryId === undefined || this.#tokens.has(entry.registryId)) {
          continue;
        }

        const token = await configuration.tokenForId(
          entry.registryId,
          directoryOf(project),
          environment,
        );

        if (token !== undefined) {
          this.#tokens.set(entry.registryId, token);
        } else if (
          await configuration.withholdsTokenForId(
            entry.registryId,
            directoryOf(project),
            environment,
          )
        ) {
          this.#withheld.add(entry.registryId);
        }
      }
    }
  }

  /** Refresh: every copy is stale, and a token is read again with the next update. */
  public expire(): void {
    this.#clients.clear();
  }

  /** A crate's versions from the index its key names. */
  public versions(key: string, signal: AbortSignal): Promise<readonly IndexVersion[]> {
    const { name, registryId } = splitLookupKey(key);

    if (registryId === undefined) {
      return this.cratesIo().versions(name, signal);
    }

    const client = this.client(registryId);

    return client
      ? client.versions(name, signal)
      : Promise.reject(new Error('The registry is no longer declared in the configuration.'));
  }

  private client(id: string): CratesIo | undefined {
    const kept = this.#clients.get(id);

    if (kept) {
      return kept;
    }

    const base = this.#configuration?.indexBase(id);

    if (base === undefined) {
      return undefined;
    }

    const name = this.#configuration?.nameOf(id);
    const label = this.#configuration?.labelOf(id) ?? 'the registry';
    const client = this.create(
      base,
      label,
      () => this.#tokens.get(id),
      name === undefined
        ? 'This source is asked without a token.'
        : `Set ${envNameOf(name)} in your environment, or \`token\` for it in your own Cargo configuration.`,
      () => this.#withheld.has(id),
    );

    this.#clients.set(id, client);
    return client;
  }
}
