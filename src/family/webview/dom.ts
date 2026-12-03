export type Child = Node | string | false | null | undefined;

export interface ElementOptions {
  readonly attributes?: Readonly<Record<string, string | undefined>>;
  readonly className?: string;
  readonly disabled?: boolean;
  /** Identifies an interactive element so focus can be restored after a re-render. */
  readonly key?: string;
  readonly onChange?: (event: Event) => void;
  readonly onClick?: () => void;
  readonly onInput?: (event: Event) => void;
  readonly title?: string | undefined;
}

/**
 * Creates an element from untrusted data safely: text is always assigned through text nodes and
 * attributes through `setAttribute`, never parsed as HTML.
 */
export function el<Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  options: ElementOptions = {},
  ...children: Child[]
): HTMLElementTagNameMap[Tag] {
  const element = document.createElement(tag);

  if (options.className) {
    element.className = options.className;
  }

  if (options.title) {
    element.title = options.title;
  }

  if (options.key) {
    element.dataset.key = options.key;
  }

  if (options.disabled !== undefined && 'disabled' in element) {
    (element as HTMLButtonElement).disabled = options.disabled;
  }

  for (const [name, value] of Object.entries(options.attributes ?? {})) {
    if (value !== undefined) {
      element.setAttribute(name, value);
    }
  }

  if (options.onClick) {
    element.addEventListener('click', options.onClick);
  }

  if (options.onChange) {
    element.addEventListener('change', options.onChange);
  }

  if (options.onInput) {
    element.addEventListener('input', options.onInput);
  }

  for (const child of children) {
    if (child !== undefined && child !== null && child !== false) {
      element.append(child);
    }
  }

  return element;
}

export function button(
  label: string,
  onClick: () => void,
  options: Omit<ElementOptions, 'onClick'> = {},
): HTMLButtonElement {
  return el(
    'button',
    { ...options, attributes: { type: 'button', ...options.attributes }, onClick },
    label,
  );
}

/** Only http(s) links are rendered; they open in the external browser through VS Code. */
export function link(label: string, href: string | undefined): HTMLElement {
  if (!href || !/^https?:\/\//iu.test(href)) {
    return el('span', {}, label);
  }

  return el('a', { attributes: { href, rel: 'noreferrer' } }, label);
}

/** A decorative VS Code codicon; pair it with visible text or an accessible name on its parent. */
export function codicon(name: string, className = ''): HTMLElement {
  return el('span', {
    attributes: { 'aria-hidden': 'true' },
    className: className ? `codicon codicon-${name} ${className}` : `codicon codicon-${name}`,
  });
}
