/*
 * The summary and Details, pure: ages, durations, the connection line,
 * the counts since Node-RED started and the answer times, and when to
 * read again.
 */

/** "just now", "4 min ago", "2 h ago" or "3 days ago". */
function agePhrase(now: number, then: number): Phrase {
  const minutes = Math.floor(Math.max(0, now - then) / MS_PER_MINUTE);
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  if (minutes < 1) return { key: 'age.now' };
  if (hours < 1) return { key: 'age.minutes', options: { count: minutes } };
  if (hours < HOURS_PER_DAY) {
    return { key: 'age.hours', options: { count: hours } };
  }
  return {
    key: 'age.days',
    options: { count: Math.floor(hours / HOURS_PER_DAY) },
  };
}

/** "under 1 min", "12 min", "3 h" or "2 days". */
function durationPhrase(ms: number): Phrase {
  const age = agePhrase(ms, 0);
  const unit = age.key.slice('age.'.length);
  return unit === 'now'
    ? { key: 'duration.short' }
    : { key: `duration.${unit}`, options: age.options };
}

/** "120 ms" or "1.8 s". */
function msPhrase(ms: number): Phrase {
  return ms < MS_PER_SECOND
    ? { key: 'duration.ms', options: { count: ms } }
    : {
        key: 'duration.seconds',
        options: { count: (ms / MS_PER_SECOND).toFixed(1) },
      };
}

/**
 * The time of a server timestamp on the browser's clock (the two clocks
 * may differ: only the age is taken from the server): "09:41", or with
 * the date when it is a day or more ago.
 */
function clockTime(now: number, then: number, browserNow: number): string {
  const age = Math.max(0, now - then);
  const options: Intl.DateTimeFormatOptions =
    age < MS_PER_DAY
      ? { hour: '2-digit', minute: '2-digit' }
      : {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        };
  return new Date(browserNow - age).toLocaleString([], options);
}

/** The summary's first line: a mark, the connection and what follows. */
function connectionLine(status: Status): {
  readonly mark: 'ok' | 'warn' | 'err' | 'none';
  readonly main: Phrase;
  readonly extra?: Phrase;
} {
  const { connectedAt, disconnectedAt } = status.stats;
  const since = (at: number | null, key: string): Phrase =>
    at === null
      ? { key: `${key}Now` }
      : {
          key,
          options: { duration: say(durationPhrase(status.now - at)) },
        };
  switch (status.connection) {
    case 'connected':
    case 'service-unavailable': {
      const isUp = status.connection === 'connected';
      return {
        mark: isUp ? 'ok' : 'warn',
        main: since(connectedAt, 'summary.connectedFor'),
        extra: { key: isUp ? 'summary.available' : 'summary.unavailable' },
      };
    }
    case 'disconnected': {
      return {
        mark: 'err',
        main: since(disconnectedAt, 'summary.offlineFor'),
        extra: { key: 'summary.retrying' },
      };
    }
    case 'refused':
    case 'not-set': {
      return { mark: 'err', main: { key: `summary.${status.connection}` } };
    }
    default: {
      return { mark: 'none', main: { key: 'summary.connecting' } };
    }
  }
}

/** The summary's second line: commands while connected, else the list. */
function secondLine(status: Status): Phrase {
  if (status.connection === 'connected') {
    return {
      key: 'summary.commands',
      options: { count: status.stats.commands },
    };
  }
  return status.listFetchedAt === null
    ? { key: 'summary.noList' }
    : {
        key: 'summary.listFrom',
        options: { age: say(agePhrase(status.now, status.listFetchedAt)) },
      };
}

/** The list's line under Details. */
function listPhrase(status: Status): Phrase {
  if (status.listFailedAt !== null) {
    return {
      key: 'details.listFailed',
      options: { age: say(agePhrase(status.now, status.listFailedAt)) },
    };
  }
  return status.listFetchedAt === null
    ? { key: 'details.listNone' }
    : {
        key: 'details.listFetched',
        options: { age: say(agePhrase(status.now, status.listFetchedAt)) },
      };
}

/** The answer times under Details, and the note that says what they cover. */
function answerPhrases(stats: Stats): {
  readonly value: Phrase;
  readonly note: Phrase;
} {
  const { answers } = stats;
  if (answers === null) {
    return {
      value: { key: 'details.noAnswers' },
      note: { key: 'details.note' },
    };
  }
  return {
    value: {
      key: 'details.answerTimes',
      options: {
        median: say(msPhrase(answers.medianMs)),
        slowest: say(msPhrase(answers.slowestMs)),
      },
    },
    note:
      answers.count < answers.kept
        ? { key: 'details.noteSoFar', options: { count: answers.count } }
        : { key: 'details.note' },
  };
}

/** What Details lists: a label and a value for each line. */
function detailLines(
  status: Status,
  here: number,
  browserNow: number,
): { readonly label: string; readonly value: string }[] {
  const { stats } = status;
  const time = (at: number): string => clockTime(status.now, at, browserNow);
  const sinceStart = (count: number): string =>
    tr('details.sinceStart', { count });
  const lines: [string, string][] = [];
  if (stats.connectedAt !== null) {
    lines.push(['details.connectedSince', time(stats.connectedAt)]);
  } else if (stats.disconnectedAt !== null) {
    lines.push(['details.offlineSince', time(stats.disconnectedAt)]);
  }
  lines.push(
    ['details.reconnects', sinceStart(stats.reconnects)],
    ['details.list', say(listPhrase(status))],
    [
      'details.devices',
      tr('details.devicesValue', { count: status.deviceCount, here }),
    ],
    ['details.commands', sinceStart(stats.commands)],
    ['details.answerTime', say(answerPhrases(stats).value)],
    ['details.unanswered', String(stats.unanswered)],
    ['details.waiting', String(status.waiting)],
    ['details.since', time(stats.since)],
  );
  return lines.map(([label, value]) => ({ label: tr(label), value }));
}

/** Whether the status says the rows shown are out of date. */
const needsRows = (shown: Overview | undefined, status: Status): boolean =>
  shown?.listFetchedAt !== status.listFetchedAt ||
  shown.listCurrent !== status.listCurrent ||
  shown.deviceCount !== status.deviceCount ||
  shown.lastReportAt !== status.lastReportAt ||
  shown.waiting !== status.waiting;

/** The wait before a failed read is tried again: longer after each. */
const nextDelay = (failures: number): number =>
  Math.min(FIRST_RETRY_MS * 2 ** Math.max(0, failures - 1), MAX_RETRY_MS);
