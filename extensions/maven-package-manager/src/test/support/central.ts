import type { HttpClient } from '../../../../../src/family/extension/http';
import { RepositoryMetadata } from '../../extension/repositoryMetadata';
import { RepositoryFiles, RepositoryPoms } from '../../extension/repositoryPoms';

/** POMs asked of Maven Central alone, as when the user's settings name no repository. */
export function centralPoms(http: HttpClient): RepositoryPoms {
  return new RepositoryPoms(new RepositoryFiles(http));
}

/** Version lists asked of Maven Central alone. */
export function centralMetadata(http: HttpClient): RepositoryMetadata {
  return new RepositoryMetadata(new RepositoryFiles(http));
}
