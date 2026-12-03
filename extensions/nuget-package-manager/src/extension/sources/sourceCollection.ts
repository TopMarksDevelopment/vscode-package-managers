import { NO_PLACE, placeOfSource } from '../../../../../src/family/extension/sourcePlace';
import type { NugetSource, NugetSourceView } from '../../shared/model';
import { feedKey } from '../feeds/packageFeedService';

/** What the view is told of a source: where it is, never the address, which can hold a credential. */
export function describeNugetSource(source: NugetSource): NugetSourceView {
  const { location, ...rest } = source;

  return { ...rest, place: placeOfSource(location) ?? NO_PLACE };
}

/** Shared inherited sources apply to every root, while workspace declarations remain independent. */
export function mergeWorkspaceSources(sources: readonly NugetSource[]): NugetSource[] {
  const seen = new Set<string>();

  return sources.filter((source) => {
    if (source.provenance === 'workspace') {
      return true;
    }

    const key = [
      source.name.toLowerCase(),
      feedKey(source.location),
      source.provenance,
      String(source.enabled),
      source.declaredIn ?? '',
      source.disabledIn ?? '',
    ].join('\0');

    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}
