/* global copyHoverRules, probe, probeHover, readTokens, selectorsNow -- the host puts probe.mjs in the same page script. */
/**
 * Runs inside the webview, after the real bundle: carries out a plan of plain steps (switch the
 * host's state, click, type, wait, measure) and posts what the probe recorded. Serialised with
 * `toString` together with the probe, so the names below are the probe's.
 */
export async function drive(plan, vscodeApi) {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const results = [];
  const errors = [];
  const matched = new Set();

  // A render that throws leaves the old page on screen, so what follows would be measured wrongly.
  window.addEventListener('error', (event) => errors.push(event.message));
  let allSelectors = [];

  copyHoverRules();

  for (const step of plan) {
    if (step.state) {
      vscodeApi.postMessage({ type: 'audit-state', name: step.state });
      await wait(400);
    } else if (step.click) {
      const target = document.querySelector(step.click);

      if (!target) {
        results.push({
          scenario: step.after ?? step.click,
          missing: step.click,
          records: [],
          regions: {},
        });
      } else {
        target.click();
      }

      await wait(400);
    } else if (step.type) {
      const input = document.querySelector(step.type);

      if (input) {
        input.value = step.text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }

      await wait(900);
    } else if (step.reduceMotion !== undefined) {
      // What VS Code puts on the body of a webview when the user asks for less motion.
      document.body.classList.toggle('vscode-reduce-motion', step.reduceMotion);
      await wait(100);
    } else if (step.wait) {
      await wait(step.wait);
    } else if (step.probe) {
      results.push(probe(step.probe));
      const now = selectorsNow();
      allSelectors = now.all;

      for (const selector of now.matched) {
        matched.add(selector);
      }

      // The same page again with a pointer over each look of control and row it has.
      results.push(
        ...probeHover(step.probe, (selectors) => {
          for (const selector of selectors) {
            matched.add(selector);
          }
        }),
      );
    }
  }

  vscodeApi.postMessage({
    type: 'audit-done',
    allSelectors: [...new Set(allSelectors)],
    errors,
    results,
    tokens: readTokens(),
    unmatched: [...new Set(allSelectors)].filter((selector) => !matched.has(selector)),
  });
}
