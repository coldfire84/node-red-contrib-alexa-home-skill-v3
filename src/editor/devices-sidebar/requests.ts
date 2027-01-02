/*
 * Reading and acting over the admin routes: what an answer means, which
 * answer is the latest, and the reader of the status and the devices.
 */

/**
 * The account's devices page on the service: only over https, and never
 * with a user name or password in the address. Undefined otherwise.
 */
function manageUrl(host: unknown): string | undefined {
  const text = asText(host).trim();
  if (text === '') return undefined;
  try {
    const url = new URL(text.includes('://') ? text : `https://${text}`);
    const isSafe =
      url.protocol === 'https:' && url.username === '' && url.password === '';
    return isSafe ? `${url.origin}/devices` : undefined;
  } catch {
    return undefined;
  }
}

/** What a failed request means, in plain words. */
function failurePhrase(xhr: { readonly status: number }): Phrase {
  if (xhr.status === HTTP_NOT_FOUND) return { key: 'notice.undeployed' };
  if (xhr.status === HTTP_TOO_MANY) return { key: 'notice.busy' };
  if (xhr.status === HTTP_FORBIDDEN) return { key: 'notice.readOnly' };
  return { key: 'notice.failed' };
}

/** What Send now answered, in plain words. */
function sendPhrase(answer: {
  readonly sending?: boolean;
  readonly devices?: number;
  readonly reason?: string;
  readonly retryInMs?: number;
}): Phrase {
  if (answer.reason === 'too-soon') {
    const seconds = Math.ceil((answer.retryInMs ?? 0) / MS_PER_SECOND);
    return { key: 'notice.tooSoon', options: { seconds } };
  }
  if (answer.reason === 'not-connected') return { key: 'notice.notConnected' };
  if (answer.reason === 'service-unavailable') {
    return { key: 'notice.serviceUnavailable' };
  }
  return answer.sending === true
    ? { key: 'notice.sending', options: { count: answer.devices ?? 0 } }
    : { key: 'notice.nothingToSend' };
}

/** Which request is the latest: answers to earlier ones are dropped. */
function createRequests() {
  let latest = 0;
  return {
    next: (): number => {
      latest += 1;
      return latest;
    },
    isLatest: (request: number): boolean => request === latest,
  };
}

/** Posts an action for an account. */
function post(action: string, accountId: string): JQuery.jqXHR {
  return $.ajax({
    url: `${ROUTES}${action}/${encodeURIComponent(accountId)}`,
    type: 'POST',
    contentType: 'application/json',
    data: '{}',
    processData: false,
  });
}

type SendAnswer = Parameters<typeof sendPhrase>[0];

/** A failed read is tried again, except when refused or not deployed. */
const outcomeOf = (xhr: { readonly status: number }): ReadOutcome =>
  xhr.status === HTTP_FORBIDDEN || xhr.status === HTTP_NOT_FOUND
    ? 'refused'
    : 'retry';

/** GETs a route for the chosen account: only the latest answer counts. */
function createGet(panel: Panel, redraw: () => void) {
  const requests = createRequests();
  const get = (
    route: string,
    done: (answer: unknown) => void,
    ended: (outcome: ReadOutcome) => void,
  ): void => {
    const request = requests.next();
    $.ajax({
      url: `${ROUTES}${route}/${encodeURIComponent(panel.accountId)}`,
      dataType: 'json',
      cache: false,
    })
      .done((answer: unknown) => {
        if (!requests.isLatest(request)) return;
        panel.failures = 0;
        panel.failure = undefined;
        panel.readAt = Date.now();
        done(answer);
        ended('done');
      })
      .fail((xhr: JQuery.jqXHR) => {
        if (!requests.isLatest(request)) return;
        panel.failures += 1;
        panel.failure = failurePhrase(xhr);
        if (xhr.status === HTTP_NOT_FOUND) {
          panel.overview = undefined;
          panel.status = undefined;
        }
        redraw();
        ended(outcomeOf(xhr));
      });
  };
  return {
    get,
    /** Drops the answers to the requests made so far. */
    forget: (): void => {
      requests.next();
    },
  };
}

/**
 * Reads the account's status or its devices, and draws them; a status
 * that shows the rows are out of date reads the devices too. `said` is
 * told how a read asked for on Refresh ended.
 */
function createReader(panel: Panel, redraw: () => void) {
  const { get, forget } = createGet(panel, redraw);
  let said: ((phrase: Phrase) => void) | undefined;
  const tellSaid = (outcome: ReadOutcome): ReadOutcome => {
    said?.(
      outcome === 'done'
        ? { key: 'notice.updated' }
        : (panel.failure ?? { key: 'notice.failed' }),
    );
    said = undefined;
    return outcome;
  };
  const readDevices = (done: (outcome: ReadOutcome) => void): void => {
    get(
      'overview',
      (answer) => {
        const overview = answer as Overview;
        panel.overview = overview;
        panel.status = overview;
        redraw();
      },
      (outcome) => {
        done(tellSaid(outcome));
      },
    );
  };
  const readStatus = (done: (outcome: ReadOutcome) => void): void => {
    let hasRows = true;
    get(
      'status',
      (answer) => {
        const status = answer as Status;
        panel.status = status;
        hasRows = !needsRows(panel.overview, status);
        if (hasRows) redraw();
      },
      (outcome) => {
        if (outcome === 'done' && !hasRows) readDevices(done);
        else done(outcome);
      },
    );
  };
  return {
    read: (kind: ReadKind, done: (outcome: ReadOutcome) => void): void => {
      if (panel.accountId === '') {
        forget();
        redraw();
        done('done');
        return;
      }
      if (kind === 'list') readDevices(done);
      else readStatus(done);
    },
    /** The next list read is for Refresh: its outcome is said. */
    saying: (next: (phrase: Phrase) => void): void => {
      said = next;
    },
  };
}
