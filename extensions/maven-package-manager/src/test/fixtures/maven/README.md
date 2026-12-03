# Maven fixtures

Written by Apache Maven 3.9.11 on Java 21.0.13 (linux/amd64) on 2026-11-19, in a scratch folder
outside the repository with a local repository of its own. Maven was online once, to fetch
`maven-help-plugin` 3.6.0 into that scratch repository, and nothing from Maven Central is in these
files.

- `reactor/` is the workspace that was run: a root (`org.example.ws:root`) whose parent is the
  remote `org.example.remote:company-parent:4`, which imports two BOMs and manages two dependencies,
  and three modules: `lib` (inherits and overrides properties), `app` (a profile on by default, one
  activated by a property, character references, CDATA, a comment and spaces in versions) and
  `tools/cli` (two levels down, its own `groupId` and `version`, `${project.parent.version}`).
- `remote/` is what the reactor reaches as remote POMs, named as a repository names them:
  `company-parent-4.pom`, the BOM `example-bom-3.1.pom` and its parent `bom-parent-1.0.pom`, and
  `second-bom-1.0.pom`. Their coordinates are made up (`org.example.remote`), so no answer of
  Central's was captured. They were installed into the scratch repository first, so the effective
  POM below could be built offline.
- `effective-pom.xml` is Maven's own model of the reactor, unedited except that the scratch folder's
  path is replaced by `/scratch`. `-Dverbose` writes, after each value, the POM and line it came
  from, which is what the model builder's test compares where it says a version was set.

- `effective-pom-maven-config.xml` is Maven's model of the same reactor on 2026-11-19, run from its
  root with a `.mvn/maven.config` of four `-D` lines (`reactor-maven.config`, beside it): the
  project's own property, a remote parent's, a BOM's own and one used inside a BOM. Every one was
  overridden, in each module that reaches it. Two more behaviours of the file were seen the same way
  and are tests with synthetic POMs: a name repeated on two lines takes the last, and a bare
  `-Dname` is `true`; a value keeps everything after the first `=`. A `.mvn/maven.config` is the
  root's: the scratch copy of `reactor` had a `.mvn` folder added, as `reactor-maven.config` says.

To make them again, with `$S` a scratch folder outside the repository:

```sh
for pom in company-parent-4 bom-parent-1.0 example-bom-3.1 second-bom-1.0; do
  mkdir -p "$S/remote/$pom" && cp "remote/$pom.pom" "$S/remote/$pom/pom.xml"
  (cd "$S/remote/$pom" && mvn -B -Dmaven.repo.local="$S/repo" install)
done
cp -r reactor "$S/ws"
(cd "$S/ws" && mvn -B -Dmaven.repo.local="$S/repo" help:effective-pom -Dverbose=true \
  -Doutput="$S/effective.xml")
sed "s#$S/ws#/scratch/reactor#g; s#$S/repo#/scratch/repo#g; s#$S#/scratch#g" "$S/effective.xml" \
  > effective-pom.xml
```

Install `bom-parent-1.0` before `example-bom-3.1`, which needs it. The other behaviours the design
lists as seen were each run as a case of one or two POMs in the same way, with `-o`; they are
written into the tests as synthetic POMs that say what Maven did.

For the `.mvn/maven.config` capture, the same, then
`mkdir "$S/ws/.mvn" && cp reactor-maven.config "$S/ws/.mvn/maven.config"` before
`help:effective-pom` (with `-Doutput="$S/effective-cfg.xml"`), and the same `sed` into
`effective-pom-maven-config.xml`.
