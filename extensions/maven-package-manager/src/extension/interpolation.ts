/**
 * Maven's `${name}` expansion, for the values of one model. A name's value can hold other names,
 * so expansion is recursive; a repository chooses every value, so it is bounded three ways: the
 * text it produces (1,000 characters, as an MSBuild property is in the NuGet manager), how deep
 * names may refer to names (32), and each name is worked out once, so a chain that doubles at every
 * step costs one pass, not two to the power of its length.
 */

export const MAX_EXPANDED_CHARACTERS = 1_000;
const MAX_DEPTH = 32;

export type Lookup<Origin> = (
  name: string,
) => { readonly origin: Origin; readonly value: string } | undefined;

export interface UsedName<Origin> {
  readonly name: string;
  /** Where the name's value was set; absent when nothing sets it. */
  readonly origin?: Origin;
}

export interface Expansion<Origin> {
  /** Names that form a cycle, in the order they were met (Maven refuses the build). */
  readonly cycle?: readonly string[];
  /** Names nothing sets, nested ones included, each once. */
  readonly missing: readonly string[];
  /** True when every name was expanded and nothing was cut. */
  readonly resolved: boolean;
  /** The expanded text; a name nothing sets stays as written. */
  readonly text: string;
  readonly tooDeep?: true;
  readonly tooLong?: true;
  /** The names the text itself refers to, first to last, each once, with where each was set. */
  readonly used: readonly UsedName<Origin>[];
}

interface Worked {
  readonly cycle?: readonly string[];
  /** How many names deep this value's own references go. */
  readonly height: number;
  readonly missing: readonly string[];
  readonly text: string;
  readonly tooLong?: true;
}

class TooDeep extends Error {}

export class Interpolator<Origin> {
  private readonly lookups = new Map<
    string,
    { readonly origin: Origin; readonly value: string } | undefined
  >();
  private readonly worked = new Map<string, Worked>();

  public constructor(private readonly lookup: Lookup<Origin>) {}

  public expand(text: string): Expansion<Origin> {
    // What is worked out during one expansion is kept only if it finished: a value cut for depth
    // is cut relative to where it was reached from, not for good.
    const pending = new Map<string, Worked>();

    try {
      const result = this.work(text, [], pending);

      for (const [name, value] of pending) {
        this.worked.set(name, value);
      }

      const used = this.usedNames(text);

      return {
        missing: result.missing,
        resolved:
          result.missing.length === 0 && result.cycle === undefined && result.tooLong === undefined,
        text: result.text,
        used,
        ...(result.cycle ? { cycle: result.cycle } : {}),
        ...(result.tooLong ? { tooLong: true as const } : {}),
      };
    } catch (error) {
      if (!(error instanceof TooDeep)) {
        throw error;
      }

      return {
        missing: [],
        resolved: false,
        text,
        tooDeep: true,
        used: this.usedNames(text),
      };
    }
  }

  private value(name: string): { readonly origin: Origin; readonly value: string } | undefined {
    if (!this.lookups.has(name)) {
      this.lookups.set(name, this.lookup(name));
    }

    return this.lookups.get(name);
  }

  private usedNames(text: string): UsedName<Origin>[] {
    const seen = new Set<string>();
    const used: UsedName<Origin>[] = [];

    for (const name of namesIn(text)) {
      if (!seen.has(name)) {
        seen.add(name);
        const found = this.value(name);
        used.push(found ? { name, origin: found.origin } : { name });
      }
    }

    return used;
  }

  private work(text: string, stack: readonly string[], pending: Map<string, Worked>): Worked {
    let output = '';
    let height = 0;
    let cycle: readonly string[] | undefined;
    let tooLong = false;
    const missing: string[] = [];

    for (const part of splitExpressions(text)) {
      if (part.kind === 'text') {
        output += part.text;
      } else if (stack.includes(part.name)) {
        cycle ??= [...stack.slice(stack.indexOf(part.name))];
        output += `\${${part.name}}`;
      } else {
        const named = this.workName(part.name, stack, pending);

        height = Math.max(height, named.height);
        cycle ??= named.cycle;
        tooLong ||= named.tooLong === true;

        for (const name of named.missing) {
          if (!missing.includes(name)) {
            missing.push(name);
          }
        }

        output += named.text;
      }

      if (output.length > MAX_EXPANDED_CHARACTERS) {
        output = output.slice(0, MAX_EXPANDED_CHARACTERS);
        tooLong = true;
        break;
      }
    }

    return {
      height,
      missing,
      text: output,
      ...(cycle ? { cycle } : {}),
      ...(tooLong ? { tooLong: true as const } : {}),
    };
  }

  private workName(name: string, stack: readonly string[], pending: Map<string, Worked>): Worked {
    const known = this.worked.get(name) ?? pending.get(name);

    if (known) {
      if (stack.length + known.height >= MAX_DEPTH) {
        throw new TooDeep();
      }

      return known;
    }

    if (stack.length >= MAX_DEPTH) {
      throw new TooDeep();
    }

    const found = this.value(name);

    if (!found) {
      return { height: 1, missing: [name], text: `\${${name}}` };
    }

    const inner = this.work(found.value, [...stack, name], pending);
    const result: Worked = { ...inner, height: inner.height + 1 };

    // A value that is part of a cycle depends on where it was reached from; it is not kept.
    if (!result.cycle) {
      pending.set(name, result);
    }

    return result;
  }
}

type Part =
  | { readonly kind: 'name'; readonly name: string }
  | { readonly kind: 'text'; readonly text: string };

/** `${` up to the next `}`, as Maven's interpolator reads it; an empty or open one is text. */
function* splitExpressions(text: string): Generator<Part> {
  let index = 0;

  while (index < text.length) {
    const start = text.indexOf('${', index);
    const end = start === -1 ? -1 : text.indexOf('}', start + 2);

    if (start === -1 || end === -1) {
      yield { kind: 'text', text: text.slice(index) };
      return;
    }

    const name = text.slice(start + 2, end);

    if (name.length === 0 || name.includes('${') || name.trim() !== name) {
      yield { kind: 'text', text: text.slice(index, start + 2) };
      index = start + 2;
      continue;
    }

    if (start > index) {
      yield { kind: 'text', text: text.slice(index, start) };
    }

    yield { kind: 'name', name };
    index = end + 1;
  }
}

/** The names a text refers to directly, in order. */
export function namesIn(text: string): string[] {
  return [...splitExpressions(text)].flatMap((part) => (part.kind === 'name' ? [part.name] : []));
}
