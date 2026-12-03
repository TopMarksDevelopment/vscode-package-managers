import { readdir, rm } from 'node:fs/promises';

const extensions = await readdir('extensions');

await Promise.all(
  [
    '.test-out',
    ...extensions.flatMap((name) => [`extensions/${name}/out`, `extensions/${name}/media`]),
  ].map((path) => rm(path, { force: true, recursive: true })),
);
