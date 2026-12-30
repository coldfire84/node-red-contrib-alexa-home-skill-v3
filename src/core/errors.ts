/**
 * Error codes, and guard(): the one way an entry point (an MQTT event, a
 * node's input or close handler, an admin route, a timer) runs the add-in's
 * code. Whatever it throws is reported with a code and never escapes, so a
 * bad message cannot stop Node-RED.
 */

/** Where an unexpected error happened. Shown in the log as `[code]`. */
export type ErrorCode =
  | 'mqtt-event'
  | 'mqtt-message'
  | 'command'
  | 'input'
  | 'state-report'
  | 'close'
  | 'admin-route';

/** An error with its code, for the log or for Node-RED's Catch nodes. */
export function codedError(code: ErrorCode, error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  return new Error(`[${code}] ${detail}`, { cause: error });
}

/**
 * Wraps an entry point: an error it throws goes to `report` as a coded
 * error instead of up the stack.
 */
export function guard<Arguments extends unknown[]>(
  code: ErrorCode,
  report: (error: Error) => void,
  run: (...args: Arguments) => void,
): (...args: Arguments) => void {
  return (...args) => {
    try {
      run(...args);
    } catch (error) {
      report(codedError(code, error));
    }
  };
}
