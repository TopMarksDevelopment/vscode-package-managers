# Written by Dart

Every file in this folder was written by Dart 3.14.1 (stable, linux_x64), or by the Dart that
Flutter 3.50.0 bundles, or is a pubspec it was run on, and is kept as written. Run with the owner's
approval (D5) on 2026-11-19, in this repository's build session.

| Path            | How                                                                                                                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `versions.json` | `test/support/captureVersions.ts`: the cases of `versionCases.ts` put to `pub_semver` 2.2.1, the only package fetched from pub.dev for it (with `collection`), then run offline                                                                        |
| `kitchen/`      | `dart pub get --no-example` on `pubspec.yaml`, with `PUB_HOSTED_URL=http://127.0.0.1:8711/pub`: a repository served from a folder on this machine, a path dependency (`../local`) and a git one (`../gitdep`)                                          |
| `workspace/`    | `dart pub get --no-example` at the root of a workspace with a folder entry, a glob (`pkgs/*`), a nested root (`tools`) and a member's path dependency on another member, against the same repository                                                   |
| `flutter/`      | `pub get --no-example` run with Flutter 3.50.0's own Dart (3.14.0, `bin/cache/dart-sdk/bin/dart`) and `FLUTTER_ROOT` set, with pub.dev as the default repository (Flutter's own packages need it) and `alpha` from the folder repository (decision D2) |

The repository served packages written for the purpose (`alpha`, `beta` with 1.2.0 retracted,
`gamma`, `hooked`); its address is in the locks as `http://127.0.0.1:8711/pub/`. No package of this
repository or any user was sent anywhere. The stray `pubspec.lock` that was planted in
`workspace/pkgs/a` was deleted by pub (`Deleting old lock-file`), as the design read.

The files are left out of Prettier (`.prettierignore`), which would otherwise rewrite them.
