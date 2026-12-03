# NuGet sources

Top Marks NuGet Package Manager delegates package-source semantics to the .NET CLI. It does not
maintain a parallel extension setting containing endpoint templates or credentials.

## Discovery

For each filesystem-backed workspace folder, the extension runs:

```dotnetcli
dotnet nuget list source --format Detailed
dotnet nuget config paths
```

Running from the workspace folder lets NuGet apply its normal configuration hierarchy, including
computer, user and directory-level `NuGet.Config` files. The UI identifies the workspace context for
each result because different roots in a multi-root workspace can resolve different effective feeds.

## Provenance

`dotnet nuget config paths` lists the configuration files in effect, nearest first. The extension
reads their `packageSources` and `disabledPackageSources` sections to show which file declares each
source and which file disables it. A `<clear />` hides every farther file for that section, as it
does in NuGet, so a declaration behind a `<clear />` is never reported as the origin.

`dotnet nuget config paths` needs the .NET 8.0.200 SDK or later. With an older SDK, only the
workspace-root `NuGet.Config` is read: sources it declares keep their actions, and every other
source reports an unknown origin rather than a guessed one.

## Changes

- **Add** writes to an existing root `NuGet.Config`, or creates a minimal one when none exists. The
  command passes that file explicitly with `--configfile`.
- **Enable**, **disable** and **remove** also pass the workspace-root file explicitly with
  `--configfile`, so they are offered only for sources that file declares. **Enable** is also
  withheld when a different file disables the source, because the workspace file cannot override
  that.
- **Remove** always requires confirmation. When a parent or user file also declares the source, the
  confirmation says that declaration will take effect instead.
- A root `NuGet.Config` that is a symbolic link is never changed: `dotnet` would rewrite the file it
  points at, which a repository can make the user's own `NuGet.Config` or anything else. Every
  command that passes `--configfile` checks the file just before `dotnet` starts, after any
  confirmation, and the reason names the file. Creating the file is refused the same way.
- **Open** opens the file that declares the source, so inherited sources can be changed with the
  tooling that owns them. A `NuGet.Config` can hold `packageSourceCredentials`, so a note beside the
  list's heading, which each button is described by, says that opening it shows what it holds.

A source's row says where it is, not its address: the host of a feed, or the folder of a local one,
and nothing of the user info, path or query, which can hold a credential. The extension host works
that out, so the view is never sent the address. Two feeds on one host are told apart by their names
(the family's [rule for source rows](architecture/package-manager-family.md#source-rows)).

Review generated `NuGet.Config` changes before committing them. Source URLs are project
configuration; feed passwords and tokens are not.

## Querying feeds

Browse, package details and update checks query every enabled source, merged in source order, with
the first source winning when two report the same package version.

- NuGet V3 feeds are queried anonymously over HTTPS using the service index, search and registration
  resources. Registration data supplies versions, listing state, licences, dependencies, deprecation
  and vulnerabilities.
- Local folder sources are read directly in both the flat (`Id.Version.nupkg`) and hierarchical
  (`id/version/id.nuspec`) layouts. They report no deprecation or vulnerability data, so a package
  installed from one is marked as not checked for vulnerabilities rather than treated as safe.
- Plain HTTP and NuGet V2 sources are listed but not queried.

A feed that fails does not hide results from the others; its error is shown beside the results.

## Authentication

Use a NuGet credential provider for authenticated sources. Credential-provider plugins extend
NuGet's authentication, not its package-source model, and are discovered by NuGet itself. The
extension does not ask for usernames or passwords and does not pass
`--store-password-in-clear-text`.

The extension's own feed queries are anonymous, so a feed that requires authentication reports that
it cannot be browsed or checked for updates. Restore and build continue to authenticate through
NuGet as usual.

## Dependency confusion

Adding public and private sources can allow an unexpected package with the same ID to be selected.
Use trusted sources, package source mapping and your organisation's feed controls. See
[NuGet package source mapping](https://learn.microsoft.com/nuget/consume-packages/package-source-mapping)
for the supported configuration model.
