# Changelog

All notable changes to this project will be documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0]

The first release. Every tab and rule is described in the [user guide](../../docs/guides/maven.md).

### Added

#### See what you use

- Every `pom.xml` in your workspace folders, outside build and vendor folders and what your
  `files.exclude` and `search.exclude` hide, with the aggregator that lists each as a module.
- **Installed**, with each dependency's version worked out as Maven builds its model: parents,
  inherited properties, managed versions and imported BOMs. Parent POMs and BOMs outside the
  workspace are fetched as data.
- **Where each version was set**: in the dependency, a property, a `dependencyManagement` or a BOM,
  with **Open** to go to that line.
- **Sources**, read-only: the repositories asked, by id and host, and whether a credential goes to
  each.
- **Browse** searches Maven Central by name, or looks up a whole `groupId:artifactId`. Your own
  `settings.xml` mirror and repositories are asked first, with the credentials it gives them.

#### Find updates and vulnerabilities

- **Updates**, by Maven's own version order. A pre-release is offered only when asked for or already
  in use, and a snapshot never.
- **Vulnerable**, from OSV, for direct and managed dependencies. Every list says that transitive
  dependencies are not checked.

#### Change your dependencies

- **Install, Remove, Update, Update all** and **Consolidate**, in a trusted workspace, made by the
  extension's own `pom.xml` editor where each version is set. A change that affects other modules is
  confirmed first. One that touches a BOM or a parent outside the workspace is refused, with the
  reason. Maven is never run.

### Security

- Nothing of yours is sent until you trust the workspace: no credential, and no artifact name to
  OSV.
- Credentials go only to the repository they belong to, never on a redirect and never to Maven
  Central. A refusal to a request made without your credential is never read as "not found".
- Your internal names stay with you: Maven Central is asked only when none of your own repositories
  lists the artifact.
- Nothing is run to read: not Maven, `mvnw`, Java or anything under `.mvn/`.
- Reads and writes stay inside the workspace, and what a repository sends is read as untrusted data.

[0.1.0]: https://github.com/TopMarksDevelopment/vscode-package-managers/releases
