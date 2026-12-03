import { toErrorMessage } from './sourcePlace';

export interface ReceiveOptions<Message extends { readonly type: string }> {
  readonly handle: (message: Message) => Promise<void>;
  readonly isValid: (value: unknown) => value is Message;
  readonly output: { appendLine(line: string): void };
  readonly showError: (message: string) => void;
}

/**
 * Every webview message is untrusted until the manager's own validator accepts it. A failure while
 * handling one is logged, with any address in it reduced to its host, and shown without detail, so
 * no path, address or response body leaks into a notification or the log.
 */
export async function receiveWebviewMessage<Message extends { readonly type: string }>(
  message: unknown,
  options: ReceiveOptions<Message>,
): Promise<void> {
  if (!options.isValid(message)) {
    options.output.appendLine('Ignored an invalid message from the package manager webview.');
    return;
  }

  try {
    await options.handle(message);
  } catch (error) {
    options.output.appendLine(`Handling ${message.type} failed: ${toErrorMessage(error)}`);
    options.showError(
      'The package manager hit an unexpected error. See the output channel for details.',
    );
  }
}
