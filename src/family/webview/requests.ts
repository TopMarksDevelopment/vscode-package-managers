/*
 * What a webview does with the answer to a request it sent. Every request carries an id, and an
 * answer to anything but the latest request is dropped, so a slow response for an older search or
 * package never replaces a newer one. The rule has one owner here; each app keeps its own models.
 */

export interface SearchState<Item> {
  readonly errors: readonly string[];
  readonly hasMore: boolean;
  readonly loading: boolean;
  readonly requestId: number;
  readonly results: readonly Item[];
}

/** What the host sent back for a search, whichever manager it is for. */
export interface SearchAnswer<Item> {
  readonly append: boolean;
  readonly errors: readonly string[];
  readonly hasMore: boolean;
  readonly requestId: number;
  readonly results: readonly Item[];
}

/**
 * The state after a search answer, or undefined when the answer is for an older request and the
 * state should stay as it is. A further page is added to what is shown without repeating a result;
 * `identity` is how two results are told to be the same one (NuGet ids ignore case).
 */
export function applySearchAnswer<Item extends { readonly id: string }>(
  current: SearchState<Item> | undefined,
  answer: SearchAnswer<Item>,
  identity: (item: Item) => string = (item) => item.id,
): SearchState<Item> | undefined {
  if (current?.requestId !== answer.requestId) {
    return undefined;
  }

  const existing = answer.append ? current.results : [];
  const seen = new Set(existing.map(identity));

  return {
    errors: answer.errors,
    hasMore: answer.hasMore,
    loading: false,
    requestId: answer.requestId,
    results: [...existing, ...answer.results.filter((result) => !seen.has(identity(result)))],
  };
}

export interface DetailsState<Data extends HasSelectedVersion> {
  readonly data?: Data;
  readonly error?: string;
  readonly id: string;
  readonly loading: boolean;
  readonly requestId: number;
  readonly version?: string;
}

interface HasSelectedVersion {
  readonly selected?: { readonly version: string } | undefined;
}

export interface DetailsAnswer<Data> {
  readonly details?: Data;
  readonly error?: string;
  readonly requestId: number;
}

/**
 * The state after a package details answer, or undefined when it is for an older request. An answer
 * that is only an error keeps the details already shown, and the version the host chose is adopted
 * only when the user had not asked for one.
 */
export function applyDetailsAnswer<Data extends HasSelectedVersion>(
  current: DetailsState<Data> | undefined,
  answer: DetailsAnswer<Data>,
): DetailsState<Data> | undefined {
  if (current?.requestId !== answer.requestId) {
    return undefined;
  }

  const data = answer.details ?? current.data;
  const version = current.version ?? answer.details?.selected?.version;

  return {
    id: current.id,
    loading: false,
    requestId: answer.requestId,
    ...(data ? { data } : {}),
    ...(answer.error ? { error: answer.error } : {}),
    ...(version ? { version } : {}),
  };
}
