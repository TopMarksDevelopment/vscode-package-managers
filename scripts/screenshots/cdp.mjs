// A minimal Chrome DevTools Protocol client over Node's built-in WebSocket: just enough to drive
// the VS Code window the screenshot script starts, so the script needs no browser-automation
// dependency. Commands go to the page, or to an attached frame when given its session.

/**
 * @param {string} url the page target's `webSocketDebuggerUrl`
 */
export async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error(`Could not connect to ${url}`)), {
      once: true,
    });
  });

  let nextId = 1;
  const pending = new Map();
  const listeners = new Set();

  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data));

    if (message.id !== undefined) {
      const waiting = pending.get(message.id);
      pending.delete(message.id);

      if (message.error) {
        waiting?.reject(new Error(`${waiting.method}: ${message.error.message}`));
      } else {
        waiting?.resolve(message.result);
      }
    } else {
      for (const listener of listeners) {
        listener(message);
      }
    }
  });

  /**
   * @param {string} method
   * @param {object} [params]
   * @param {string} [sessionId] an attached frame's session; the page's own when left out
   */
  function send(method, params = {}, sessionId = undefined) {
    const id = nextId++;
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    return new Promise((resolve, reject) => pending.set(id, { method, reject, resolve }));
  }

  /**
   * The value of an expression, which may be a promise.
   *
   * @param {string} expression
   * @param {string} [sessionId]
   */
  async function evaluate(expression, sessionId = undefined) {
    const result = await send(
      'Runtime.evaluate',
      { awaitPromise: true, expression, returnByValue: true },
      sessionId,
    );

    if (result.exceptionDetails) {
      throw new Error(`${expression}\n${result.exceptionDetails.exception?.description ?? ''}`);
    }

    return result.result.value;
  }

  return {
    close: () => socket.close(),
    evaluate,
    /** @param {(message: any) => void} listener */
    on: (listener) => listeners.add(listener),
    send,
  };
}
