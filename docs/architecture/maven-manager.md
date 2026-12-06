# Maven manager design

The Maven manager (`extensions/maven-package-manager`) lists the dependencies that the `pom.xml`
files of a workspace declare, and says for each where its version was set: written in the
dependency, a property, a parent POM's `dependencyManagement` or an imported bill of materials
(BOM). It reads POMs with its own code and edits them with its own editor: it never runs Maven. How
to use it is in [its README](../../extensions/maven-package-manager/README.md); what every manager
shares is in [the family design](package-manager-family.md).

## What it does

- **Installed** lists every declared `<dependency>` with the version Maven would use, worked out
  from the POMs, and where that version was set. **Open** goes to the line when it is in the
  workspace.
- **Updates** and **Vulnerable** check direct and managed dependencies against the version lists of
  Maven Central or the user's own repositories, and against [OSV](https://osv.dev).
- **Install**, **Update**, **Update all**, **Remove** and **Consolidate** edit the `pom.xml` where
  the version is set.
- **Browse** searches Maven Central by name, or looks up a `groupId:artifactId` typed in full.
- **Sources** shows, read-only, the repositories asked, in order, and what is never asked.

## Why it runs no program

Maven has no inert way to read a project. Running `mvn` or `mvnw` reads `.mvn/jvm.config`, which can
run code before any POM is read, then runs the project's build extensions and plugins, and sends the
credential of each `<server>` in `settings.xml` to any repository a POM declares with the same id.
So the manager runs nothing, trusted or not: not `mvn`, `mvnw`, Java or anything under `.mvn/`. It
reads the POMs itself, and because Maven has no command that adds, updates or removes a dependency
and no lockfile, a change is an edit of `pom.xml` and nothing else.

The cost is that only what the POMs say can be known. Transitive dependencies (which version of a
dependency's own dependencies is used) are decided by Maven's resolver over the whole graph, so they
are not listed or checked, and every list says so. A "Resolve with Maven" command is not offered,
for the reasons above. If transitive checks are added, the route is the manager's own resolver,
applying Maven's mediation to POMs fetched as data.

Gradle is out of scope for the same reason: `build.gradle` and `build.gradle.kts` are programs, so a
project's dependencies are known only by running Gradle.

## Finding projects

A project is a `pom.xml` in a `file:` workspace folder, outside `.git/`, `node_modules/`, `target/`
and `.mvn/`, and outside the `src/` folder of any folder that holds a `pom.xml` (the POMs under
`src/it/` or `src/test/resources/` are test inputs). At most 1,000 are read; more are named, not cut
silently. A project is named by its `artifactId`.

- **Reactors.** A module that does not exist is named on the aggregator. A module whose path is
  absolute or leaves the workspace folder, once links are resolved, is named and never read.
- **Parents in the workspace** are looked for where Maven looks: at `<relativePath>` (`../pom.xml`
  when absent, nowhere when empty), and only there. The file there is the parent when its
  coordinates match the reference as written. Otherwise the parent is fetched as data
  ([Sources](#sources)).
- **A path that leaves the workspace** is never read, so a repository cannot make the extension read
  another part of the disk. The default `../pom.xml` of the top POM usually points out of the
  workspace, and Maven then goes to its repositories, so that default is fetched as Maven would. A
  `relativePath` written out explicitly is the author saying the parent is there, so it is named and
  not replaced by a download that may be another file.
- **A POM Maven would refuse** (XML that is not well formed, a parent cycle, a root that is not
  `project`) is a project with a reason and no rows.

### Reading `pom.xml`

The reader uses `fast-xml-parser` with its validator, at most 100 elements deep, and a file of at
most 2 MB. A document type declaration of any kind is refused before parsing, which rules out entity
expansion and external entities; a real POM has none. Only XML's five named references and numeric
character references are decoded, and any other `&name;` refuses the file. Two of one element where
one is expected is refused, as Maven's strict reader refuses it. Element names become keys of
`Map`s, never of objects, so `__proto__` is an ordinary name.

A POM is read up to 5,000 dependencies and managed dependencies, 2,000 properties, 1,000 modules and
100 profiles; past that it is refused rather than cut silently.

## Working out a version

A version is often not in the dependency. The manager builds the model as Maven does
(`extension/pomModel.ts`) and keeps, for every value, where it came from:

1. **Lineage.** The project, its parent, its parent's parent, from the workspace or fetched as data.
   At most 32 levels; a cycle is a reason.
2. **Inheritance.** Each property's nearest definition wins. Managed dependencies and dependencies:
   the project's own, then each ancestor's whose key is not there yet. An inherited dependency is a
   row of each child, marked with the POM that declares it.
3. **Interpolation.** `${name}` is expanded in the project's own context: the `project.*`, `pom.*`
   and `project.parent.*` names, and the properties from step 2. Each expansion is capped at 1,000
   characters and 32 steps. A name with no value, or a cycle, stays unresolved and the row says why.
4. **Imports.** Each managed entry of type `pom` and scope `import` is a BOM, built by the same
   steps in its own context, from the workspace when it is a workspace POM, otherwise fetched. The
   first import wins, and anything the project or its parents manage wins over every import. At most
   16 levels of imports; a cycle is named.
5. **Versions.** A written version wins; otherwise the managed entry for
   `groupId:artifactId:type:classifier`. A dependency with neither has no version, which Maven
   refuses, and the row says so.

The Installed tab names the origin: **literal**, **property** (and the POM that set it), **managed**
(here or in a parent), **BOM** (and the import), or **unknown** with the reason.

Not worked out, and said so:

- **Profiles.** Whether a profile applies depends on the machine and the build. A project's own
  profiles are shown, each worked out as if it alone were on. A parent's or BOM's profiles are not
  applied.
- **The environment, Java's system properties and the command line** are never read into a version,
  so `${env.X}` and `${java.version}` stay unknown. This keeps a value from the user's environment
  out of every request, row and log.
- **`.mvn/maven.config`.** Its `-Dname[=value]` lines are read as Maven applies them: as user
  properties that win over a POM's property of the same name. The nearest `.mvn/maven.config` above
  a POM is used, inside the workspace and not a link; up to 64 KB and 500 properties. A name
  starting `env.`, `project.` or `pom.` is ignored. Every other argument (`-s`, `-P`, `-T`) is
  counted and left: a settings file it names is never read.
- **Build extensions, model-changing plugins and Maven 4's model 4.1.0** are not seen.

## Versions and updates

Versions are compared by Maven's own order (`extension/versions.ts`), which is not semver:
`1.0-alpha-1 < 1.0-RC1 < 1.0-SNAPSHOT < 1.0 == 1.0.0 < 1.0-sp1 < 1.0.1`. It is Maven 3.9's
`ComparableVersion` rewritten, and is tested against what that class answers for every pair of 277
versions. A version is at most 200 characters, so one built to be slow to compare cannot be.

- **A range** stays a range and is not looked up: which version it gives is the resolver's choice.
- **An update** is the highest listed version above the one in use. A pre-release is offered only
  when asked for or already in use; a snapshot never. An update stays **within the flavour**:
  `31.1-jre` is offered `33.8.0-jre`, never `33.8.0-android`, which Maven orders on one line with it
  but which is a different build.
- `latest` and `release` in `maven-metadata.xml` are shown, never used to choose an update: a
  publisher may leave them stale.

## Sources

The manager asks for two kinds of file: the POM of a parent or BOM that is not in the workspace
(`<group>/<artifact>/<version>/<artifact>-<version>.pom`), and an artifact's version list
(`<group>/<artifact>/maven-metadata.xml`). It asks **the repositories Maven would ask**:

- With no settings, **Maven Central** at `https://repo.maven.apache.org/maven2/`, fixed in the code
  (`CENTRAL_URL` in `extension/repositories.ts`).
- Otherwise what **the user's own Maven settings** make it ([below](#the-users-settings)): the
  mirror Maven would choose, the repositories of active settings profiles before it, or nothing when
  the settings say offline or a settings file is not valid.
- **Never a repository a POM declares.** `<repositories>` are read only so the view can say a POM
  names some; they are never asked, and no credential is sent to one, whatever its id.

Only plain coordinates are asked for (`[A-Za-z0-9_.-]`, no `..`, no expression), never a range or a
snapshot, and never an artifact that is a project of the workspace: its name is internal. Requests
go through the family's HTTP client (30 seconds and 32 MB a request) with no redirect followed: a
redirect is a failure. At most 200 remote POMs and 1,000 version lists a refresh, six requests at a
time; the rest are named as not looked up. A release POM never changes, so each answer is kept until
**Refresh**; a failure is not kept.

An answer is data: parsed by the same reader, never run, written or shown as a link. A version list
must name the artifact asked for, and one of more than 20,000 versions is refused whole. A 404 is
"not there", never "does not exist"; a 401 or 403 is a refusal, never "not found".

**Which repository answers.** A POM: the repositories are asked in order, and only a plain "not
there" passes the coordinates on to the next; any other failure ends the lookup. A version list:
each of the user's repositories is asked in order and the lists are merged; the first failure ends
the lookup rather than give a list that may be short. **Maven Central itself is asked for a version
list only when none of the user's own repositories lists the artifact**, so an internal name a
settings repository lists is never sent to Central (`RepositoryMetadata.versions` in
`extension/repositoryMetadata.ts`).

### The user's settings

`extension/userSettings.ts` reads `~/.m2/settings.xml` and `conf/settings.xml` under `MAVEN_HOME` or
`M2_HOME`, trusted or not, since both are the user's own files. The installation's file is read only
when that variable is an absolute path: a relative one would be resolved from where VS Code was
started, which can be the repository. Both are read with the POM reader's refusals, at most 200 of
any list and 1,000 characters a value, and merged as Maven merges them. A file over a bound stops
every request, rather than be taken as "no mirror", which could send internal coordinates to
Central.

- **Which repositories, in order.** The repositories of active settings profiles (listed in
  `<activeProfiles>`, or `activeByDefault` when none is listed), then Central. One is kept for each
  id, as Maven keeps them; a settings repository with the id `central` takes Central's place. Each
  is replaced by the mirror Maven chooses (`mirrorOf` matched as Maven's `matchPattern` does). A
  profile turned on by a condition (a property, a JDK, a file) is not decided, and its repositories
  are not asked. At most 20 repositories.
- **Never asked**, each a Sources row with the reason: a blocked mirror; an address over plain http
  to another machine (Maven 3.9 blocks it too); an address that holds `${…}`, which Maven fills from
  properties `.mvn/maven.config` can set; an address with a query or fragment, or that is not http
  or https.
- **Offline, or a settings file that is not valid** (not well-formed, a document type declaration,
  over 2 MB or over the reader's limits): nothing is asked at all. A file that is missing or cannot
  be opened (`readUserSettings` reads it with the family's `readTextUpTo`) counts as absent, so
  Maven Central is asked as it is with no settings.

### Credentials

A credential comes only from the user's settings, and goes only to the address they declare it for:
the user name and password in a mirror's or repository's own address (Maven prefers them), else the
`<server>` with that mirror's or repository's id.

- **Only once the workspace is trusted.** Before trust a configured credential is withheld, and the
  environment is not read for one (`credentialFor` in `extension/userSettings.ts`).
- **Never to a repository a POM declares**: those are never asked.
- **Never to Maven Central's own hosts** ([below](#design-decisions)).
- **Only over https or to this machine**, and only to an address below the repository's own
  (`RemoteRepository.request` in `extension/repositories.ts`). Every request asks for redirects as
  they are (`redirect: 'manual'`), and a redirect is a failure, so a credential never follows one.
- **What is used.** A password or user name written as it is, or exactly `${env.NAME}` read from the
  user's real environment (never from `.mvn/maven.config`, so a repository cannot choose the
  password). An encrypted password is never decrypted: the Sources row says so and names
  `<password>${env.NAME}</password>`, which Maven reads too. Any other `${…}`, a private key, and a
  server's HTTP headers are not used.
- **Sent with the first request**, where Maven sends it only after a 401. The address is the one the
  user's settings declare, over https or to this machine, so waiting for the challenge adds only a
  round trip. The consequence is that a repository that would never have asked receives it.
- **Held privately.** A repository keeps its address and `Authorization` header as private fields;
  only its id and host are shown, logged or thrown, and it prints as JSON without either.

A 401 or 403 is marked on the repository's Sources row, never read as "not found", and forgotten on
Refresh and when trust is granted.

### Search

Browse's search asks `https://search.maven.org/solrsearch/select` (`extension/centralSearch.ts`).
The only thing sent is the text typed in the Browse box, cleaned to words (`[A-Za-z0-9._:-]`, so no
query syntax and no `&`, `#` or `%`), at most 128 characters, never a name from a project or POM. A
newer search cancels the one before it; no redirect is followed. An answer is read for `g`, `a` and
`latestVersion` only, each checked as a plain coordinate, at most 20 results and 1 MB.

Search runs only while Maven Central itself is in the route. When the user's settings mirror Central
or replace it, or say offline, Browse looks up a `groupId:artifactId` typed in full in the user's
repositories instead, and says why it does not search.

### Advisories

OSV's `Maven` ecosystem, through the family's OSV client (`api.osv.dev`), with `groupId:artifactId`
and the version in use. Only a name and a version are sent, and only:

- in a trusted workspace;
- for an artifact whose version list Maven Central itself gave (`planAudits` in
  `extension/packageChecks.ts`), so what goes to a third party is already public. An internal
  artifact, a project of the workspace, and an artifact only a mirror or a settings repository lists
  are not sent, and the row says why;
- for a version that is one (not a range, snapshot or unresolved name), at most 1,000 artifacts, in
  batches of 100.

A failed batch leaves its packages unchecked, with the reason; nothing is "clear" because a request
failed. A cost: a user whose settings mirror Central gets no advisories, since a mirror also serves
internal names.

## Before the workspace is trusted

The manager meets [the family rule](package-manager-family.md#before-the-workspace-is-trusted). It
runs nothing and writes nothing, trusted or not.

| Reads                                                                            | Asks, with no credential                                                                                                                                    | Not before trust             |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Every `pom.xml`; `.mvn/maven.config`'s `-D` lines; the user's own `settings.xml` | Maven Central, or the mirror and settings repositories the user's settings name, for parent POMs, BOMs and version lists; `search.maven.org` for typed text | OSV; changes; any credential |

A parent POM or a BOM is fetched before trust because without it a project with a remote parent
(every Spring Boot project) has no version at all. What the repository chooses is only which
coordinates are asked, of an address it cannot change, and what comes back is read as data.

**A withheld credential's 404 ends the lookup.** A repository asked without the credential the
user's settings give it (withheld before trust, or one that cannot be used here) may hide what it
holds from a stranger behind a 404. That 404 is a failure marked on its row, and the coordinates are
asked of no later repository, Central included (`askRepository` and `askedWithoutItsCredential` in
`extension/repositories.ts`).

## Changes

Changes need a trusted workspace and run one at a time.

**Where an edit goes** (`extension/placement.ts`) is where the version was found:

- **A literal** is changed in the `<version>` it is written in: the dependency's own, or a
  `dependencyManagement` entry of a workspace POM, in a profile when that is where it is.
- **A property** is changed at its definition in a workspace POM's own `<properties>`, when the
  version is exactly `${name}` and the value is plain.
- **An inherited dependency** is changed in the parent that declares it.
- **Refused, with the reason**: a version a BOM manages (changing the import would move everything
  the BOM manages); a version or property set in a parent outside the workspace, in
  `.mvn/maven.config` or in a profile's properties, or not set at all; a version written as more
  than one property or a property and more; a property built from others; a range; and a property
  also used anywhere the editor cannot see the effect (a plugin, another property, even a comment).

**Who an edit changes** is every project whose version is set by the same property or entry. A
change that edits a place another project shares is confirmed first, naming each place and project.

**The editor** (`extension/pomEdit.ts`) replaces the text of one `<version>` or property, adds one
`<dependency>` after the last, or removes one, as text spliced into the file. It reads the result
again and compares it with what the edit means; any difference and nothing is written. It refuses an
element that holds a comment, CDATA, a character reference or a child; an empty `<version/>`; a
document type declaration; an encoding other than UTF-8; a namespace prefix; and a value that is not
a plain version. A missing `<dependencies>` is not created. The line endings, indentation and a
byte-order mark are kept.

**The run** (`extension/changeRun.ts`) plans from a fresh read of every POM, writes one POM at a
time through the family writer (`writeRefusal` and `FileTransaction` in
`src/family/extension/fileWrites.ts`: not a link, inside a workspace folder once links are resolved,
not over unsaved editor changes, through a temporary file and a rename), and reads each file back.
Each file must still be the text the plan was made from. Any failure puts back every file the change
wrote, byte for byte. Afterwards the workspace is read again and each version compared with what was
chosen; a difference (a `.mvn/maven.config` that overrides the property, say) is reported.

## Holds

A hold (see the family design) keeps a declaration out of Update all, Update selected, a row's
Update and Consolidate. An edit can reach a held declaration in more ways than can be listed: a
property, a compound version or a range built from one, a parent's management, a BOM imported at a
property (or two BOMs at one), a BOM another BOM imports, a BOM that is a workspace module, a
property set from another. So none is listed. The check (`extension/holdCheck.ts`) asks the
resolver.

**The check.** The workspace is read once as it is, then again with the planned edits made in
memory, by the same discovery and model builder that read versions for the view. Every held
declaration (by project, artifact, profile, type, classifier and which of those it is) is compared
across the two reads. Some edits are kept as they are without a read: one that sets the place a held
declaration's version is set, and one in a POM a held declaration of unknown version is read from.
The rest are checked together, so when nothing held moves the check is one read. When something does
move, the edits are split in halves, and each half that moves a held declaration is split again,
down to the single edit. When neither half moves it, the edits move it only together, and halving
finds those edits. What is left is checked again for more before the plan is made again without the
edits found. Each is named in the reason ("_edit_ would also change _artifact_, which is held in
_project_", or "_edit_, made together with _other_, … so neither is made"). An edit the editor
refuses cannot be read again with it made, so it is not made either.

Within one check:

- each POM is parsed once;
- the search and file reads are kept;
- only the projects with a hold have their models built;
- the host gets a turn every 20 ms or so.

At 300 modules, an Update all with 20 holds that a BOM import reaches takes a couple of seconds. The
check is shown in progress. Cancel stops it before the next read, and a check that ends after Cancel
is dropped. Either way nothing is changed.

**It fails closed.** A held declaration's version is unknown when it cannot be worked out, and also
when its project's model has a parent or BOM that could not be read. That covers a POM that is not
there, a failure, Maven offline in the user's settings, the cap, and a POM the marks have no kept
answer for. An earlier import could manage the held artifact, so what an edit does to it cannot be
seen. For such a declaration, every workspace POM its model was read from is kept as it is:

- its own;
- its parents;
- each workspace BOM it imports, with or without a profile;
- each of those BOMs' parents and imports in turn.

Discovery records, for each project, the POMs its model was read from (`ChangeIndex.consulted`) and
the parents and BOMs it could not read (`ChangeIndex.unreadable`), from the model builder. A held
declaration counts as moved when any of these happens:

- its version changes or is lost;
- it is no longer declared;
- its model comes to be read from other POMs;
- the parents and BOMs it cannot read change, such as an Update to a BOM version that cannot be
  read.

Offline this keeps more than a hold needs, by design. The reason says so: the edit is not made "even
if it would not move it, until what is missing can be read".

**Network.** A change's check may fetch a remote POM it needs, such as the BOM version an Update
would import, since what the edit does to a held declaration cannot be known otherwise. It reads one
set of remote answers for the whole check. Every answer kept until Refresh is reused, so a POM
already read is not asked for again. The cap of 200 remote POMs counts each read of the check
separately, as each refresh does. The marks' check asks no repository: a remote POM it has no kept
answer for reads as unreadable, so a place whose change needs one counts as reaching a hold.

**The marks.** After each refresh and each hold or release, in the background, each place a
declaration's version is set is given a version no POM has (`0.0.0-hold-check`) and checked as an
edit would be. A declaration whose place would move a held one is marked held through sharing, with
no tick box and its Update disabled. A place in a POM a held declaration of unknown version is read
from is marked without a read. Each mark records which holds it comes from, so releasing a hold
drops its marks at once, without waiting for the new run. At most 200 places are read for. Past that
nothing more is marked, and the change's own check still keeps every held declaration as it is. A
newer run stops the older one before its next read.

## Fixtures

The tests read real output where it matters and synthetic input everywhere else:

- **From Maven, offline:** `fixtures/maven/reactor/`, a reactor with a remote parent, profiles and a
  module two levels down; `fixtures/maven/remote/`, the POMs it reaches as remote ones (synthetic
  coordinates); and `effective-pom.xml` and `effective-pom-maven-config.xml`, what Maven wrote for
  that reactor with `help:effective-pom -Dverbose`, without and with a `.mvn/maven.config`. The
  model builder must produce the same version, and the same origin, for every dependency.
  `fixtures/maven/version-order/` holds what Maven's `ComparableVersion` answered for every pair of
  a set of versions.
- **From Maven Central, its search and OSV**, captured once and saved unedited with a README of each
  URL, time and status: `central-metadata/`, `central-search/` and `osv/`.
- **Synthetic:** every hostile input (document type declarations and entities, deep nesting,
  oversized POMs, property and parent cycles, paths that leave the workspace or go through a link),
  and every answer the fake Central gives.

## Design decisions

- **Maven never sends a credential to Central's own hosts, and neither does this view.** Central
  never asks for one, so Maven never sends one there. The test is the host, not the id or kind: an
  address on `repo.maven.apache.org` or `repo1.maven.org`, in any case, on any port, with or without
  a final dot, is never given a credential, whether it is the built-in Central or a settings
  repository or mirror of any id that the user's settings write there. The hosts are a fixed list,
  `CENTRAL_HOSTS`, tested by `isCentralHost` in `extension/repositories.ts`; `RemoteRepository`
  refuses to be built with a credential for one, and `request` never attaches one to an address on
  one. A tool such as Artifactory generates a `<server id="central">`, so going by the id would send
  that password to Central with every request.
- **A mirror of Central is asked in its place, and OSV only about what Central itself lists.** A
  mirror also serves internal artifacts, so a name found there is not known to be public.
- **Central is asked before trust, with no credential.** Waiting for trust, as NuGet does, would
  leave every project with a remote parent without versions, and gain nothing a registry lookup does
  not already concede.
- **An explicit `relativePath` out of the workspace is not replaced by a download**; the default one
  is, as Maven would do.
- **Profiles are shown, not decided**, since activation on this machine is not the build's.
- **The search service is `search.maven.org`'s Solr API.** It answers plain JSON to a GET with no
  key or session. Sonatype documents it but no longer invests in it; if it is withdrawn, search
  fails with the reason in the view, and Browse by `groupId:artifactId` still works.
- **A property used anywhere else is refused**, a comment included, rather than changed with a
  warning, because the editor cannot see the effect of the other use.

## Limits

User-facing limits are also in [Known limits](../known-limits.md).

- **Transitive dependencies** are not listed or checked ([why](#why-it-runs-no-program)).
- **A version can differ from the build's** where the build passes `-D`, activates a profile, sets a
  property in a settings profile, or uses a plugin or extension that changes the model.
- **Browse shows the first 20 results**, with no "show more" and no total, because Central caps a
  page at twenty. A mirror or a private repository is not searched, since no repository manager's
  search is standard.
- **Not read:** a settings profile turned on by a condition, settings profiles' properties, a
  parent's or BOM's profiles, an encrypted password (`settings-security.xml`), a private key, a
  server's HTTP headers, and `${…}` in a settings value other than `${env.NAME}` in a user name or
  password. Each is named on its Sources row.
- **Snapshots** and a repository's own snapshot or update policy: only releases are looked up.
- **Changes the editor refuses** ([Changes](#changes)), including a version a BOM manages and a
  missing `<dependencies>` or property, which is not created.
- **No advisories** for an artifact only a mirror or settings repository lists.
- **A lookup stops at the first failing repository**: a parent or BOM a later repository has is not
  found while an earlier one fails, until Refresh. Passing the name on could send an internal name
  to Central.
- **Maven 4** (model 4.1.0, `<subprojects>`) and **Gradle** are not read.
- **The nearest `.mvn/maven.config` above a POM is used**, where Maven uses the nearest `.mvn`
  folder: a nearer `.mvn` without the file is not seen.
- **The repository chooses which coordinates are asked**, as with any registry lookup: up to 200
  POMs a refresh, and the coordinates of an internal parent are sent to Central when the user's
  settings name no mirror. Maven itself does the same.
