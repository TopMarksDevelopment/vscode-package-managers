# Documentation conventions

## Sources of truth

- The root `README.md` introduces the suite and links to each extension. Each extension's own
  `README.md` is for its users: purpose, features, installation, configuration and common workflows.
  It is also that extension's Marketplace page, so link to other files by relative path and let the
  packaging step make them absolute.
- `CONTRIBUTING.md` is for contributors: prerequisites, local setup, validation commands, pull
  requests and release boundaries.
- `SECURITY.md` covers supported versions and private vulnerability reporting. It must not invite
  reporters to disclose vulnerabilities in a public issue.
- Each extension's `CHANGELOG.md` records its user-visible released changes. Follow Keep a Changelog
  headings and link each release to its GitHub comparison.
- `docs/architecture/` explains durable design decisions and component boundaries. Keep it current;
  git history records superseded designs.
- `docs/standards/` contains repository policy. Do not duplicate these rules in tool-specific
  instruction files.

## GitHub collaboration

Use Issues for actionable bugs, feature requests and scoped work. Use Discussions for questions,
proposals and ideas that are not ready to become work. Pull requests explain why a change is needed,
summarize its behavior, and provide reproducible verification. Link instead of copying the same
decision into an issue, discussion, pull request and repository document.

Close or update an issue when its accepted behavior changes. Architecture and user documentation
must be updated in the same pull request as the behavior they describe; an issue comment is not a
substitute for durable docs.

## Writing style

- Use concise British English and sentence-case headings.
- Address the reader directly and use active voice.
- Introduce an acronym on first use unless it is part of a product name.
- Use fenced blocks with a language identifier for commands and code.
- Link to stable headings or repository-relative files rather than line numbers, generated artifacts
  or local absolute paths.
- Add alternative text to meaningful images. Decorative images use empty alternative text.
- Mark experimental behavior explicitly and state the supported VS Code and .NET project formats
  where relevant.

## General rules

- Write for the reader who wasn't in the room. Don't assume familiarity with a conversation or a
  prior session — name files, commands and decisions explicitly.
- Prefer rewriting a doc in place over letting it accumulate contradictory layers. The exception is
  anything explicitly designated append-only (working-memory/session logs) — there, the history is
  the point.
- Link liberally between docs rather than restating context. A doc that needs background from
  another one should link to it, not copy it.

## Screenshots

The images in the READMEs and in [getting started](../getting-started.md) are taken by a script, not
by hand, so they can be taken again for each release and look the same each time:

```powershell
npm run compile
npm run screenshots                       # every image
npm run screenshots -- --only javascript  # those whose path contains "javascript"
```

It starts a real VS Code with the built extensions, at one step of zoom (120%), at twice the pixel
density and in Dark Modern only (the Marketplace page cannot swap images by theme), against the
made-up projects in `scripts/screenshots/demo-workspaces/`. Lookups are live, so it needs the
network and the tools each manager's README lists under Requirements on the `PATH` (without the .NET
SDK, for one, the NuGet view says so instead of listing packages), and the versions and advisories
shown are the day's. On Linux without a display it runs itself under `xvfb-run`. It is not part of
`npm run check` or CI: it needs the network and a window, and the result is reviewed by eye before
committing.

- **What each image shows** is listed in `scripts/screenshots/shots.mjs`. Add a shot there, never a
  hand-made image.
- **Where images live.** An extension's own images go in its `images/` folder, which the `files`
  list in its `package.json` leaves out of the VSIX; `scripts/package.mjs` tells vsce to point the
  Marketplace page at GitHub's copy. Suite-wide images go in `docs/images/`.
- **Where images go on the page.** A manager README keeps its introduction free (for a video
  thumbnail, when one exists) and shows its two screenshots in a **What it looks like** section
  straight after Features, listed under Project links. The two
  `<img src="..." width="49%" alt="...">` tags go inside one `<p>`, each on its own line, so they
  sit side by side on GitHub, the Marketplace and VS Code's extension page and wrap only on a narrow
  screen. One italic caption goes under the pair ("Left: ... Right: ..."). The `<p>` is needed:
  without it GitHub treats each line that starts with `<img` as an HTML block of its own and puts
  each image in a separate paragraph, so they stack whatever their width. Don't float a manager's
  screenshots: VS Code's extension page ignores `align`, so a float there stacks the images and
  wraps the text around nothing. A small "where to click" image may float right beside the text it
  illustrates (`<img align="right" width="40%" ...>`, as in getting started and the container
  README), with `<br clear="right">` before the next heading so the heading doesn't wrap around it.
  The repository README shows the one wide shot under its introduction.
- **The demo projects are made up** and pin old public packages on purpose, so that Updates and
  Vulnerable have rows. Never put a real project, private package or credential in them. When a pin
  stops showing what its shot needs, swap in another public package, as for the
  [sandbox](../../sandbox/README.md#keeping-it-useful).
- **Alt text** says what the image shows (which manager, which tab, what stands out), not just
  "screenshot". Update it when a new run changes what the image shows.
