# Getting started

## Requirements

- VS Code 1.116 or later. An older VS Code does not load the extensions.
- A folder on this machine's disk, local or remote. Virtual workspaces are not supported.
- The tools of the ecosystems you use, as each manager's README lists under Requirements.

## Install from the Marketplace or Open VSX

Every extension is on the Visual Studio Marketplace, which VS Code installs from, and on
[Open VSX](https://open-vsx.org/namespace/TopMarksDevelopment), which VSCodium, Cursor, Gitpod,
Eclipse Theia and other editors install from. The steps are the same in each.

1. Open the Extensions view.
2. Search for **Top Marks Package Managers**, or for one manager by name, such as **Top Marks NuGet
   Package Manager**.
3. Select **Install**. Installing a manager installs the shared container with it.
4. Open a folder or workspace that holds one or more projects.

<img align="right" width="40%" src="../extensions/package-manager-container/images/where-to-click.png" alt="Where to click: the Top Marks Package Managers icon, outlined, in the Activity Bar, and the side bar it opens, with one collapsed view per installed manager">

Each manager's view is in the **Top Marks Package Managers** container in the Activity Bar. With
more than one manager installed, the views start collapsed, so open the one you want. Drag a view or
use **Move View** from its header menu to place it elsewhere. Run **Focus Package Manager** for that
manager (for example **Top Marks NuGet Package Manager: Focus Package Manager**) if the view is
hidden.

Until you trust the workspace, a manager runs nothing, changes nothing and sends no credential. Each
manager's README says what it does before trust.

<br clear="right">

## Install a development VSIX

`npm run package` writes one VSIX per extension to `dist/`. Every manager depends on the shared
container, so install that first:

```powershell
npm ci
npm run package
code --install-extension .\dist\top-marks-package-managers-0.1.0.vsix
code --install-extension .\dist\top-marks-nuget-package-manager-0.1.0.vsix
```

## Troubleshooting

Run the tool's own version command (such as `dotnet --info` or `cargo --version`) in the same
environment as the VS Code extension host. With Remote Development, the tools must be installed on
the remote side, because the extensions run with the workspace.

A manager does not use a program in a folder of the open workspace, nor give one on the `PATH` to
the tools it runs. If it says a tool was not found and that folders on the `PATH` were passed over,
you have most likely opened your home folder, which holds `~/.cargo/bin`, `~/.local/bin` and the
like: open the project's own folder instead, or set the manager's path setting to the program.

For command failures, run **Output: Show Output Channels** and select the manager, such as **Top
Marks NuGet Package Manager**. The output channel hides credentials it recognises, but private
source locations may still be sensitive, so redact them before you share a log.

What the managers cannot do, and what to do about it, is in [Known limits](known-limits.md).
