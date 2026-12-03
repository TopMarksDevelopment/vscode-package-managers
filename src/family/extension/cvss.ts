import type { Severity } from '../severity';

/**
 * The base score of a CVSS v3.0 or v3.1 vector, worked out as the specification does, because OSV
 * gives a vector and no number. A vector of any other version, or one that is incomplete, repeats a
 * metric or holds a value the specification does not have, has no score: it is never guessed at.
 * Temporal and environmental metrics are read past, since the base score is what a severity is.
 */
export function baseScoreOfVector(vector: string): number | undefined {
  if (vector.length > 200) {
    return undefined;
  }

  const [prefix, ...parts] = vector.split('/');

  if (prefix !== 'CVSS:3.1' && prefix !== 'CVSS:3.0') {
    return undefined;
  }

  const metrics = new Map<string, string>();

  for (const part of parts) {
    const [name, value, ...extra] = part.split(':');

    if (!name || !value || extra.length > 0 || metrics.has(name)) {
      return undefined;
    }

    metrics.set(name, value);
  }

  const scopeChanged = metrics.get('S') === 'C';
  const attackVector = pick(metrics, 'AV', { A: 0.62, L: 0.55, N: 0.85, P: 0.2 });
  const complexity = pick(metrics, 'AC', { H: 0.44, L: 0.77 });
  const privileges = pick(
    metrics,
    'PR',
    scopeChanged ? { H: 0.5, L: 0.68, N: 0.85 } : { H: 0.27, L: 0.62, N: 0.85 },
  );
  const interaction = pick(metrics, 'UI', { N: 0.85, R: 0.62 });
  const scope = pick(metrics, 'S', { C: 1, U: 1 });
  const impacts = (['C', 'I', 'A'] as const).map((name) =>
    pick(metrics, name, { H: 0.56, L: 0.22, N: 0 }),
  );

  if (
    attackVector === undefined ||
    complexity === undefined ||
    privileges === undefined ||
    interaction === undefined ||
    scope === undefined ||
    impacts.some((impact) => impact === undefined)
  ) {
    return undefined;
  }

  const [confidentiality, integrity, availability] = impacts as [number, number, number];
  const sub = 1 - (1 - confidentiality) * (1 - integrity) * (1 - availability);
  const impact = scopeChanged ? 7.52 * (sub - 0.029) - 3.25 * (sub - 0.02) ** 15 : 6.42 * sub;
  const exploitability = 8.22 * attackVector * complexity * privileges * interaction;

  if (impact <= 0) {
    return 0;
  }

  return roundUp(Math.min((scopeChanged ? 1.08 : 1) * (impact + exploitability), 10));
}

function pick(
  metrics: ReadonlyMap<string, string>,
  name: string,
  values: Readonly<Record<string, number>>,
): number | undefined {
  const value = metrics.get(name);

  return value !== undefined && Object.hasOwn(values, value) ? values[value] : undefined;
}

/** The smallest number with one decimal that is not below the input, without the float's drift. */
function roundUp(input: number): number {
  const scaled = Math.round(input * 100_000);

  return scaled % 10_000 === 0 ? scaled / 100_000 : (Math.floor(scaled / 10_000) + 1) / 10;
}

/** CVSS's bands; a score of none has no band, so it is unknown rather than low. */
export function severityOfScore(score: number): Severity {
  return score >= 9
    ? 'critical'
    : score >= 7
      ? 'high'
      : score >= 4
        ? 'moderate'
        : score > 0
          ? 'low'
          : 'unknown';
}
