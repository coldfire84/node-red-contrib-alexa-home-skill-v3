/*
 * Reading and acting over the admin routes: what an answer means, which
 * answer is the latest, and the reader that polls the status and fetches
 * the devices when they change.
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

/** GETs a route for the chosen account: only the latest answer counts. */
function createGet(panel: Panel, redraw: () => void) {
  const requests = createRequests();
  let isReading = false;
  const get = (
    route: string,
    done: (answer: unknown) => void,
    said?: (phrase: Phrase) => void,
  ): void => {
    const { accountId } = panel;
    const request = requests.next();
    isReading = true;
    $.ajax({
      url: `${ROUTES}${route}/${encodeURIComponent(accountId)}`,
      dataType: 'json',
      cache: false,
    })
      .done((answer: unknown) => {
        if (!requests.isLatest(request)) return;
        panel.failures = 0;
        panel.failure = undefined;
        done(answer);
        said?.({ key: 'notice.updated' });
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
        said?.(panel.failure);
      })
      .always(() => {
        if (requests.isLatest(request)) isReading = false;
      });
  };
  return {
    get,
    isReading: (): boolean => isReading,
    /** Drops the answers to the requests made so far. */
    forget: (): void => {
      requests.next();
    },
  };
}

/** Reads the account's status and devices, and draws them. */
function createReader(panel: Panel, redraw: () => void) {
  const { get, isReading, forget } = createGet(panel, redraw);
  /** The devices, on opening, on Refresh and when the status changed. */
  function loadDevices(said?: (phrase: Phrase) => void): void {
    listAccounts(panel);
    if (panel.accountId === '') {
      forget();
      redraw();
      return;
    }
    get(
      'overview',
      (answer) => {
        const overview = answer as Overview;
        panel.overview = overview;
        panel.status = overview;
        redraw();
      },
      said,
    );
  }
  /** The small status, every STATUS_INTERVAL_MS while the tab is open. */
  function poll(): void {
    if (isReading() || panel.accountId === '') return;
    get('status', (answer) => {
      const status = answer as Status;
      panel.status = status;
      if (needsRows(panel.overview, status)) loadDevices();
      else redraw();
    });
  }
  return { loadDevices, poll };
}
