import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import org.apache.maven.artifact.versioning.ComparableVersion;

/**
 * Writes what Maven's own ComparableVersion says of every pair in a fixed list of versions, to
 * standard output as JSON. Nothing here is the extension's: it only asks Maven's class.
 */
public final class CaptureVersionOrder {
  public static void main(String[] args) {
    Set<String> corpus = new LinkedHashSet<>();
    String[] bases = {"1", "1.0", "1.1", "1.0.1", "2.0", "10.0"};
    String[] qualifiers = {
      "", "-alpha", "-alpha-1", "-a1", "-beta", "-b2", "-milestone", "-m1", "-M1", "-rc", "-RC1",
      "-cr2", "-snapshot", "-SNAPSHOT", "-ga", "-final", "-release", "-sp", "-sp1", "-jre", "-1",
      "-2", ".1", ".RELEASE", ".Final", ".GA", "-foo", "-FOO", ".foo", "foo1"
    };
    for (String base : bases) {
      for (String qualifier : qualifiers) {
        corpus.add(base + qualifier);
      }
    }
    String[] odd = {
      "0", "00", "0.0", "0.0.0", "0-0", "1.0.0", "1.0.0.0", "1-final", "1.0-ga", "1.0.0.RELEASE",
      "1.0.0-beta.1", "1.0.0-rc.1", "1.0.0-alpha.beta", "1.0-alpha-1.2", "1.0.0-SNAPSHOT",
      "1.0-20240101.120000-1", "1.0.0-20240101.120000-1", "01", "1.01", "1.001", "1..0", "1.-1",
      "1.0--1", "1.0-", "1.", "-1", ".1", "1.0.1.1", "1.2.3.4.5.6.7.8", "1_0", "1.0_1", "1+build",
      "1.0+1", "1.0+build.5", "99999999999999999999", "1.99999999999999999999",
      "1.100000000000000000000", "9223372036854775807", "9223372036854775808",
      "2147483647", "2147483648", "3.12.0", "3.14.0", "31.1-jre", "32.1.3-jre", "32.1.3-android",
      "2.25.4", "2.14.1", "2.0-alpha1", "2.0-beta9", "2.0-beta10", "2.0-rc1", "2.0-RC2",
      "4.12", "4.13.2", "5.10.0", "5.10.0-M1", "5.10.0-RC1", "6.0.0-SNAPSHOT", "6.0.0.RELEASE",
      "Hoxton.SR1", "2020.0.0", "2020.0.0-M3", "1.0.0.Final", "1.0.0.CR1", "1.0.0.Beta1",
      "1.0.0.Alpha1", "1.0.0.Alpha2", "1.0.0.SP1", "r1", "r10", "R2", "b1", "v1", "v1.0", "1v0",
      "abc", "ABC", "a", "z", "1a", "1b", "1m", "1m1", "1rc", "1x", "1-x", "1.x", "1.0.x",
      "1.0.0-x.y.z", "1.0.0-1.2.3", "1.0-0", "1.0-00", "1.0.0-0.0", "1.0-sp-1", "1.0-sp.1",
      "1.0-final-1", "1.0-ga-1", "1.0.final", "1.0.ga", "1.0.sp1", "1.0.SNAPSHOT"
    };
    for (String version : odd) {
      corpus.add(version);
    }
    List<String> versions = new ArrayList<>(corpus);
    StringBuilder out = new StringBuilder();
    out.append("{\n  \"maven\": \"3.9.11\",\n  \"versions\": [\n");
    for (int i = 0; i < versions.size(); i++) {
      out.append("    ").append(quote(versions.get(i)));
      out.append(i + 1 < versions.size() ? ",\n" : "\n");
    }
    out.append("  ],\n  \"canonical\": [\n");
    for (int i = 0; i < versions.size(); i++) {
      out.append("    ").append(quote(new ComparableVersion(versions.get(i)).getCanonical()));
      out.append(i + 1 < versions.size() ? ",\n" : "\n");
    }
    out.append("  ],\n  \"matrix\": [\n");
    for (int i = 0; i < versions.size(); i++) {
      ComparableVersion left = new ComparableVersion(versions.get(i));
      StringBuilder row = new StringBuilder();
      for (int j = 0; j < versions.size(); j++) {
        int result = left.compareTo(new ComparableVersion(versions.get(j)));
        row.append(result < 0 ? '<' : result > 0 ? '>' : '=');
      }
      out.append("    ").append(quote(row.toString()));
      out.append(i + 1 < versions.size() ? ",\n" : "\n");
    }
    out.append("  ]\n}\n");
    System.out.print(out);
  }

  private static String quote(String text) {
    return "\"" + text.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
  }
}
