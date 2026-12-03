import type { PackagePublisher } from '../../shared/model';
import type { PackageOwnership } from '../feeds/packageFeed';

export interface FeedOwnership extends PackageOwnership {
  readonly feedName: string;
}

/**
 * Prefers the feed's owner accounts, which a publisher cannot choose, over the authors a package
 * declares for itself; only owners can be verified.
 */
export function describePublisher(
  ownership: FeedOwnership | undefined,
  authors: string | undefined,
): PackagePublisher | undefined {
  if (ownership) {
    return { name: ownership.owners, ownersFrom: ownership.feedName, verified: ownership.verified };
  }

  return authors ? { name: authors, verified: false } : undefined;
}
