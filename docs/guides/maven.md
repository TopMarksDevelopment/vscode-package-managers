# Maven Package Manager guide

How the Top Marks Maven Package Manager works for you: what each tab shows, how a change is made,
what is fetched and from where, and what is sent with a credential. Start with the
[README](../../extensions/maven-package-manager/README.md) for installation; the
[Maven design](../architecture/maven-manager.md) explains why the manager works this way.

- [What the view shows](#what-the-view-shows)
- [Making changes](#making-changes)
- [What is fetched, and from where](#what-is-fetched-and-from-where)
- [Private registries and credentials](#private-registries-and-credentials)
- [Advisories, and what is never asked](#advisories-and-what-is-never-asked)
- [Known limits](#known-limits)

This extension runs nothing: not Maven, not `mvnw`, not Java, and nothing under `.mvn/`. The only
files it changes are `pom.xml` files in your workspace, with its own editor, when you ask it to.

## What the view shows

- **Installed** lists the dependencies every project declares, grouped by `groupId:artifactId`
  across projects, with the version Maven would use as far as the POMs say it: a property is
  expanded, a parent's or a BOM's managed version is applied, and a range stays a range.
- **Where each version was set** is said on every declaration: written in the dependency, a property
  and the POM that sets it, the `dependencyManagement` that manages it (this project's, a parent in
  the workspace, or a parent from Maven Central), or the BOM it came from and the import that
  brought it in. **Open** goes to that line when it is in your workspace.
- **Projects** are every `pom.xml` outside `target/`, `.mvn/`,
  [the folders every manager skips](../known-limits.md#projects-in-skipped-or-excluded-folders-are-not-listed)
  and what your excludes hide, and outside a project's own `src/` folder, where test POMs live. A
  project shows the aggregator that lists it as a module.
- **Parents are found as Maven finds them**: at `relativePath` (`../pom.xml` by default) when the
  coordinates there match, and otherwise from Maven Central or the repositories your own Maven
  settings name. A dependency inherited from a parent is listed on each project that inherits it,
  and says which parent declares it.
- **Profiles are shown, not decided.** A dependency only a profile declares says so, and how the
  profile is turned on (by default, by a property, a JDK, an operating system or a file); its
  version is worked out as if that profile were on.
- **Updates** lists the artifacts that have a newer version on Maven Central or your own
  repositories, by Maven's own version order (which is not semver:
  `1.0-alpha-1 < 1.0-RC1 < 1.0 == 1.0.0 < 1.0-sp1`). A pre-release is offered only when you ask for
  it, with the filter in the toolbar or when you already use one; a version is only offered within
  its flavour, so Guava's `-jre` is never offered `-android`. **Update** and **Update all** move
  each version where it is set.
- **Vulnerable** lists the artifacts whose version in use has a known vulnerability, from
  [OSV](https://osv.dev), with how severe, and a banner on the other tabs opens it. **Transitive
  dependencies are not checked**: Maven has no lockfile, so which version of a dependency's own
  dependencies is used is known only when Maven builds, and many advisories (Log4Shell among them)
  reach a project that way. Every list says so.
- **Browse** searches Maven Central by name (such as `guava`) and lists up to 20 results as
  `groupId:artifactId` with the newest version Central gives. Only the text you type is sent, to
  `search.maven.org`; nothing from your projects is. Type a whole `groupId:artifactId`, such as
  `com.google.guava:guava`, to look that artifact up without a search, and open a result for the
  versions Maven Central lists. Search is asked in an untrusted workspace too, since what it sends
  is what you typed. It is not asked when your Maven settings say offline or mirror Central; a whole
  `groupId:artifactId` is then looked up in your own repositories.
- **Sources** lists, read-only, the repositories asked, in the order Maven asks them: Maven Central,
  or the mirror your settings choose for it, and the repositories of your active settings profiles,
  each by its id and host, with whether a credential is sent to it and a 401 or 403 it last
  answered. It also says what is never asked or read, and why: a repository a POM declares, a
  settings file `.mvn/maven.config` names, an address over plain http, an encrypted password.
  **Open** shows your own settings file.
- **Details** show, for each project, the version, how it is written, where it was set, the scope,
  type and classifier, what could not be worked out and why, the advisories for the versions in use
  and the versions Maven Central or your own repositories list.
- **`.mvn/maven.config`**'s `-D` lines are read, as data, and win over a POM's property of the same
  name as they do in Maven. Its other arguments (`-s`, `-P` and the rest) are not read or followed.
- **Readable in every built-in theme**, with the layout, colours and controls the other managers
  share.
- **Choose updates, or hold a package.** Tick rows on **Updates** and use **Update selected**, or
  **Hold** a package in its details to keep it out of every bulk update and its own **Update**; see
  [Choosing updates and holding packages](../architecture/package-manager-family.md#choosing-updates-and-holding-packages).

The filter button in the view's title bar, beside Refresh, hides the filter box and the project
picker, or shows them again. The project picker appears when the workspace has more than one
project.

Reading and checking need neither Maven nor Java: POMs are read by the extension, up to 1,000 of
them, each up to 2 MB. A POM with a document type declaration is not read, and a `relativePath` or
module that leads outside the workspace is named and never read.

## Making changes

- **Changes edit the `pom.xml` where the version is set**: the `<version>` written in the
  dependency, the property it uses, or the `dependencyManagement` of a parent in your workspace.
  When that place is shared, such as a property in the root POM that several modules use, you are
  asked first, and told every module it changes. **Install** sets a version, or adds a
  `<dependency>` to a project's `<dependencies>`; **Remove** takes a project's own declaration out;
  **Consolidate** brings an artifact declared at different versions to the highest one in use.
- **Some versions are not changed, and the view says why**: one a BOM manages, one set in a parent
  outside your workspace, a property set in `.mvn/maven.config` or a profile, a version made of more
  than one property, a range, and a property also used somewhere the editor cannot see the effect of
  (a plugin, another property, a comment). Comments, CDATA or a character reference in the element
  to be changed, or a document type declaration, also stop the change.
- **Every change is checked.** Each file is read again just before it is written, and must be as it
  was when the change was planned; it is not written through a link, outside your workspace or over
  unsaved changes in the editor, and is written whole through a temporary file. If any file fails,
  every file the change had written is put back. Afterwards the POMs are read again and each version
  compared with what you chose.

## What is fetched, and from where

A parent POM or a BOM that is not in your workspace is fetched **as data**, so that a project whose
parent is, say, `spring-boot-starter-parent` can say which version it manages. So is each artifact's
list of versions (`maven-metadata.xml`). They are asked of **Maven Central**
(`repo.maven.apache.org`) or, when your own Maven settings (`~/.m2/settings.xml`, or
`conf/settings.xml` under `MAVEN_HOME` or `M2_HOME`, when that is an absolute path) name them,
**your mirror and the repositories of your active settings profiles**, in the order Maven asks them.
A settings repository with the id `central` takes Maven Central's place, as it does in Maven. Only
plain coordinates are asked for, never a snapshot or a range, at most 200 POMs and 1,000 version
lists a refresh, over https (or to this machine), and no redirect is followed. Each answer is kept
until **Refresh**.

## Private registries and credentials

**Credentials** come only from your own settings and environment, and go only to the address they
are declared for: the `<server>` whose id is your mirror's or settings repository's, or a user name
and password written in that address. A password written as it is, or as `${env.NAME}`, is used. An
encrypted password is never decrypted: write `<password>${env.NAME}</password>` instead, which Maven
reads too. No credential is sent until you trust the workspace, and no credential is ever sent to
Maven Central itself, even by a `<server>` with the id `central`. Unlike Maven, which waits to be
asked, the extension sends the credential with its first request to the address it is declared for.

## Advisories, and what is never asked

**OSV** (`api.osv.dev`) is asked only in a trusted workspace, and only for the name and version of
an artifact that Maven Central itself lists, so the name of an internal artifact, one only your
mirror serves, or a project of your workspace, is never sent to OSV. Its coordinates are still asked
of your own repositories, and of Maven Central when none of yours lists it: Maven Central is asked
for an artifact's versions only when none of your own repositories lists it.

- **The repositories a POM declares are never asked, and no credential is ever sent to one**,
  whatever its id (Maven would send your server's credential to a POM's repository of the same id).
- **A settings file a repository names** (`-s` in `.mvn/maven.config`) is never read, and nothing in
  `.mvn/maven.config` fills a value in your settings.
- **If your own Maven settings work offline, or one of them is not valid** (not well-formed XML, a
  document type declaration, larger than 2 MB, or over the reader's limits), nothing is asked at
  all, and the versions that need a remote POM say why. A settings file that is missing or cannot be
  opened (a folder, or one you may not read) counts as absent, so Maven Central is asked as it is
  with no settings.
- **Your environment is never read into a version.** `${env.NAME}` and Java's properties
  (`${java.version}`) stay unknown, so a value from your environment cannot reach a request.

In a workspace you have not trusted, the extension reads POMs and fetches from Maven Central or your
own repositories as data with no credential, and nothing is sent to OSV and no `pom.xml` is changed
until you trust it. A repository of yours that answers "not found" to a request without the
credential your settings give it is not believed, and the name is asked of no other repository. It
runs nothing in either case.

## Known limits

The [design](../architecture/maven-manager.md#limits) gives the reason for each limit, and
[Known limits](../known-limits.md#maven) says what you can do about the ones you are most likely to
meet.

- **Browse shows the first 20 results** of a search, with no "show more" and no total; narrow the
  words or type the coordinates. A mirror or private repository is not searched.
- **Settings profiles turned on by a condition**, their properties, a private key, a server's HTTP
  headers and `settings-security.xml` are not read.
- **A missing `<dependencies>` or property is not created**: add the list by hand first, and a BOM's
  import is never changed for one artifact.
- **Transitive dependencies** are decided by Maven's resolver when it builds, so they are not
  listed, and not checked for updates or vulnerabilities.
- **The command line, settings profiles and the environment** can set properties Maven uses and the
  view does not see, so a version they set is shown as unknown.
- **A parent's or a BOM's profiles** are not applied.
- **Maven 4** (model 4.1.0) and **Gradle** are not read.
