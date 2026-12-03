/**
 * Runs inside the webview, so it may use nothing but the page. It records what the browser resolved
 * for each piece of visible text, icon and control, and leaves every judgement to the caller, which
 * has the WCAG arithmetic and its tests. Serialised with `toString`, so it must stay self-contained.
 */
/** The classes that make an element look as it does: the hover pass's own mark is not one. */
function looksOf(element) {
  return [...element.classList].filter((name) => name !== FORCED_HOVER).join('.');
}

export function probe(scenario, within) {
  const root = document.getElementById('app');
  const clear = 'rgba(0, 0, 0, 0)';
  const pathOf = (element) => {
    const parts = [];

    for (let node = element; node && node !== root; node = node.parentElement) {
      parts.unshift(node.tagName.toLowerCase() + (looksOf(node) ? `.${looksOf(node)}` : ''));
    }

    return parts.slice(-3).join(' > ');
  };
  // From the element outwards: what is painted behind it, and how translucent each layer is.
  const layersOf = (element) => {
    const layers = [];
    let opacity = 1;

    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      opacity *= Number(style.opacity);

      if (style.backgroundColor !== clear) {
        layers.push({ color: style.backgroundColor, opacity });
      }
    }

    return { layers, opacity: opacity };
  };
  const records = [];

  const visit = (element) => {
    const style = getComputedStyle(element);

    if (style.display === 'none' || style.visibility === 'hidden') {
      return;
    }

    const rect = element.getBoundingClientRect();
    const text = [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join('')
      .trim();
    const isIcon = element.classList.contains('codicon');
    // A button labelled by an element inside it (an accordion header) is judged by that text.
    const labelled = element.matches('button') && element.textContent.trim() !== '';
    // The search box's edge is its wrapper's, so the input inside it is not a control of its own.
    const isControl =
      !labelled &&
      (element.matches('select, button, .search, .source-status') ||
        (element.matches('input') && !element.parentElement?.classList.contains('search')));
    const { layers, opacity } = layersOf(element);

    const border = (side) =>
      parseFloat(style[`border${side}Width`]) > 0 && style[`border${side}Style`] !== 'none'
        ? style[`border${side}Color`]
        : undefined;
    const record = (kind, label, drawn) => ({
      scenario,
      path: pathOf(element),
      text: label.slice(0, 60),
      kind,
      tag: element.tagName.toLowerCase(),
      type: element.type,
      color: style.color,
      fontSize: parseFloat(style.fontSize),
      fontWeight: parseInt(style.fontWeight, 10),
      opacity,
      layers,
      border: [border('Top'), border('Right'), border('Bottom'), border('Left')].find(Boolean),
      outline: style.outlineStyle !== 'none' ? style.outlineColor : undefined,
      disabled: Boolean(element.closest(':disabled')),
      decorative: element.closest('[aria-hidden="true"]') !== null,
      hasText: Boolean(label),
      ...drawn,
    });

    if (rect.width > 0 && rect.height > 0) {
      if (text || isIcon || isControl) {
        records.push(record(text ? 'text' : isIcon ? 'icon' : 'control', text, {}));
      }

      // The author's pseudo-elements are not in the tree: the hint in an empty field is text, and the
      // tick in a checked box is a graphic, each read from the style the browser resolved for it.
      if (element.matches('input[placeholder]') && element.value === '') {
        const hint = getComputedStyle(element, '::placeholder');

        records.push(
          record('text', element.placeholder, {
            color: hint.color,
            fontSize: parseFloat(hint.fontSize),
            fontWeight: parseInt(hint.fontWeight, 10),
            opacity: opacity * Number(hint.opacity),
            path: `${pathOf(element)} > ::placeholder`,
          }),
        );
      }

      if (element.matches('input[type="checkbox"]:checked')) {
        records.push(
          record('icon', '', {
            color: getComputedStyle(element, '::before').borderRightColor,
            path: `${pathOf(element)} > ::before`,
          }),
        );
      }
    }

    for (const child of element.children) {
      visit(child);
    }
  };

  visit(within ?? root);

  // A state forced on one element measures what is under it, not the page's regions again.
  if (within) {
    return { scenario, records };
  }

  const top = (selector) => {
    const element = root.querySelector(selector);
    return element ? Math.round(element.getBoundingClientRect().top + scrollY) : undefined;
  };
  const heightOf = (selector) =>
    [...root.querySelectorAll(selector)].map((element) =>
      Math.round(element.getBoundingClientRect().height),
    );
  const firstContent = root.querySelector(
    '.package-list, .source-list, .details, .project-choices',
  );

  // Anything still moving, which a person who asked for less motion must not have on screen.
  const animated = [...root.querySelectorAll('*')]
    .filter((element) => {
      const style = getComputedStyle(element);
      return style.animationName !== 'none' && style.display !== 'none';
    })
    .map(pathOf);

  return {
    scenario,
    records,
    animated,
    reducedMotion: document.body.classList.contains('vscode-reduce-motion'),
    // Everything fixed above the content, then each region on its own, at the frame's width.
    chromeHeight: firstContent
      ? Math.round(firstContent.getBoundingClientRect().top + scrollY)
      : undefined,
    regions: {
      toolbar: heightOf('.toolbar'),
      tabs: heightOf('.tabs'),
      notices: heightOf('.notice'),
      banner: heightOf('.vulnerability-banner'),
      listHeading: heightOf('.list-heading, .summary'),
      detailsAdvisories: heightOf('.advisories'),
      detailsProjects: heightOf('.project-choices'),
      detailsActions: heightOf('.details-actions'),
      firstRow: heightOf('.package-row').slice(0, 1),
      toolbarTop: [top('.toolbar')],
    },
    pageHeight: document.documentElement.scrollHeight,
  };
}

/** The theme's own variables, read once: what every `var(--vscode-…)` in the stylesheet came from. */
export function readTokens() {
  const tokens = {};
  const style = document.documentElement.style;

  for (let index = 0; index < style.length; index += 1) {
    const name = style.item(index);

    if (name.startsWith('--vscode-')) {
      tokens[name] = style.getPropertyValue(name).trim();
    }
  }

  return tokens;
}

/**
 * Every colour-bearing selector of the shared stylesheet, and which of them match something in the
 * page now. The caller unions the matches over the scenarios, so what no scenario drew is visible.
 */
export function selectorsNow() {
  const properties = ['color', 'background', 'background-color', 'border', 'border-color'];
  const all = [];
  const matched = [];

  for (const sheet of document.styleSheets) {
    if (!sheet.href?.endsWith('main.css')) {
      continue;
    }

    for (const rule of sheet.cssRules) {
      if (
        !(rule instanceof CSSStyleRule) ||
        !properties.some((name) => rule.style.getPropertyValue(name))
      ) {
        continue;
      }

      for (const selector of splitSelectorList(rule.selectorText).map((part) => part.trim())) {
        // The copies made for the hover pass are not rules of their own.
        if (selector.includes(FORCED_HOVER)) {
          continue;
        }

        all.push(selector);

        try {
          if (document.querySelector(drawnBy(selector))) {
            matched.push(selector);
          }
        } catch {
          // A selector the browser will not parse here is left unmatched.
        }
      }
    }
  }

  return { all, matched };
}

/**
 * The class the hover pass puts where `:hover` was. Not a name the stylesheet uses, so a copy of a
 * rule applies only to what the pass marks.
 */
const FORCED_HOVER = 'audit-hover';

/**
 * The selector to look for, to say a rule was drawn. A pseudo-element is drawn by its element, and
 * `:disabled` and the focus states are not what the rule is judged by (a disabled control is left
 * out of the verdicts, and the focus ring is measured on its own). `:hover` is the exception: it
 * counts only on an element the hover pass has marked, so a rule that needs a pointer shows as not
 * drawn until a pass has put one there.
 */
/**
 * A selector list's selectors, split only at the commas between them, not those in `:not(…)`. The
 * same function as `splitSelectorList` in `src/family/test/support/undrawn.ts`, which is tested;
 * this page script cannot import it.
 */
function splitSelectorList(list) {
  const selectors = [];
  let depth = 0;
  let start = 0;

  for (let index = 0; index < list.length; index += 1) {
    const character = list[index];

    if (character === '(' || character === '[') {
      depth += 1;
    } else if ((character === ')' || character === ']') && depth > 0) {
      depth -= 1;
    } else if (character === ',' && depth === 0) {
      selectors.push(list.slice(start, index));
      start = index + 1;
    }
  }

  return [...selectors, list.slice(start)];
}

function drawnBy(selector) {
  return selector
    .replace(/:not\(:disabled\)/gu, '')
    .replace(/:(focus-visible|focus-within|disabled)/gu, '')
    .replace(/:hover/gu, `.${FORCED_HOVER}`)
    .replace(/::[a-z-]+/gu, '');
}

/**
 * `:hover` cannot be set from the page, so each rule that has it is copied, straight after itself so
 * the cascade keeps its order, with a class where the pseudo-class was. Nothing else about the rule
 * changes: same specificity, same declarations.
 */
export function copyHoverRules() {
  for (const sheet of document.styleSheets) {
    if (!sheet.href?.endsWith('main.css')) {
      continue;
    }

    for (let index = sheet.cssRules.length - 1; index >= 0; index -= 1) {
      const rule = sheet.cssRules[index];

      if (rule instanceof CSSStyleRule && rule.selectorText.includes(':hover')) {
        sheet.insertRule(rule.cssText.replace(/:hover/gu, `.${FORCED_HOVER}`), index + 1);
      }
    }
  }
}

/**
 * What a pointer would do: for one element of each look that a `:hover` rule styles, mark it and its
 * ancestors (a hovered button hovers its row too) and measure the row or source it sits in. Calls
 * `drawn` with the selectors that matched while the marks were on.
 */
export function probeHover(scenario, drawn) {
  const root = document.getElementById('app');
  const subjects = new Set();

  for (const sheet of document.styleSheets) {
    if (!sheet.href?.endsWith('main.css')) {
      continue;
    }

    for (const rule of sheet.cssRules) {
      if (!(rule instanceof CSSStyleRule) || rule.selectorText.includes(FORCED_HOVER)) {
        continue;
      }

      for (const selector of splitSelectorList(rule.selectorText)) {
        if (selector.includes(':hover')) {
          try {
            for (const element of root.querySelectorAll(
              selector.trim().replace(/:not\(:disabled\)|:hover/gu, ''),
            )) {
              // A disabled control does not react to a pointer.
              if (!element.closest(':disabled')) {
                subjects.add(element);
              }
            }
          } catch {
            // A selector the browser will not parse here has nothing to hover.
          }
        }
      }
    }
  }

  // One element of each look: the rule is about the look, and every copy of it is drawn alike.
  const looks = new Map();

  for (const element of subjects) {
    const look = `${element.tagName}.${[...element.classList].sort().join('.')}`;

    if (!looks.has(look)) {
      looks.set(look, element);
    }
  }

  const results = [];

  for (const element of looks.values()) {
    const label = `${scenario}, pointer over ${element.tagName.toLowerCase()}${looksOf(element) ? `.${looksOf(element)}` : ''}`;
    const marked = [];

    for (let node = element; node && node !== document.documentElement; node = node.parentElement) {
      node.classList.add(FORCED_HOVER);
      marked.push(node);
    }

    results.push(probe(label, element.closest('.package-row, .source') ?? element));
    drawn(selectorsNow().matched);

    for (const node of marked) {
      node.classList.remove(FORCED_HOVER);
    }
  }

  return results;
}
