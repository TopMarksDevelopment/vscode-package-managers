# Maven's version order, as Maven answered it

`comparable-version.json` is what Apache Maven 3.9.11's own class,
`org.apache.maven.artifact.versioning.ComparableVersion` (from `maven-artifact-3.9.11.jar`, Java
21.0.13, linux/amd64), answered on 2026-11-19 for every pair of a fixed list of 277 versions:

- `versions`: the list. Six bases (`1`, `1.0`, `1.1`, `1.0.1`, `2.0`, `10.0`) each with 30
  qualifiers (`-alpha`, `-a1`, `-M1`, `-RC1`, `-cr2`, `-SNAPSHOT`, `-ga`, `-final`, `-sp1`, `-jre`,
  `.RELEASE`, `-foo`, `foo1`, …), and about a hundred others: leading zeros, empty segments, numbers
  past `long`, Guava's, Spring's and Log4j's own versions, and separators in odd places.
- `canonical`: `getCanonical()` of each, which is what Maven says a version is once its trailing
  nothing is dropped.
- `matrix`: row _i_, column _j_ is `<`, `=` or `>` as `versions[i]` compares with `versions[j]`.

The manager's order (`extension/versions.ts`) is its own code, and `versions.unit.test.ts` holds it
to every one of the 76,729 answers. Nothing here was edited.

To make it again, with the Maven distribution at `$MAVEN_HOME` and `$S` a scratch folder outside the
repository:

```sh
javac -d "$S" -cp "$MAVEN_HOME/lib/maven-artifact-3.9.11.jar" CaptureVersionOrder.java
java -cp "$S:$MAVEN_HOME/lib/maven-artifact-3.9.11.jar" CaptureVersionOrder > comparable-version.json
```

`CaptureVersionOrder.java` only asks Maven's class; it holds none of the extension's rules.
