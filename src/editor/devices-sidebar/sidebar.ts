/*
 * The sidebar itself: the tab, its reads (live.ts), and add() and
 * remove(), which come and go with the account node type (alexa.html).
 */

const model = {
  usageOf,
  missingNodes,
  rowOf,
  rowsOf,
  agePhrase,
  durationPhrase,
  msPhrase,
  clockTime,
  connectionLine,
  secondLine,
  detailLines,
  answerPhrases,
  needsRows,
  nextDelay,
  propertyWords,
  manageUrl,
  typeWord,
  failurePhrase,
  sendPhrase,
  createRequests,
  createLive,
  aged,
};

/** The panel's times moved on to now, drawn again (live.ts). */
function ageTimes(panel: Panel, redraw: () => void): void {
  const now = Date.now();
  const elapsed = now - panel.readAt;
  panel.status = aged(panel.status, elapsed);
  panel.overview = aged(panel.overview, elapsed);
  panel.readAt = now;
  redraw();
}

/** Calls `run` once after `ms`; returns a function that cancels it. */
function after(ms: number, run: () => void): () => void {
  const timer = window.setTimeout(run, ms);
  return () => {
    window.clearTimeout(timer);
  };
}

/** The panel's reads, on the editor's comms and timers. */
const liveFor = (
  panel: Panel,
  read: LiveOptions['read'],
  redraw: () => void,
): ReturnType<typeof createLive> =>
  createLive({
    comms: RED.comms,
    isShown: () => panel.view.content.is(':visible'),
    accountId: () => panel.accountId,
    read,
    after,
    retryDelay: () => nextDelay(panel.failures),
    tick: () => {
      ageTimes(panel, redraw);
    },
  });

function createSidebar() {
  const view = createView();
  const panel: Panel = {
    view,
    accountId: '',
    isReadOnly: !canWrite(),
    filter: 'all',
    isDetailsOpen: false,
    isBridgeOpen: true,
    isElsewhereOpen: false,
    isMissingOpen: false,
    openRows: new Set(),
    overview: undefined,
    status: undefined,
    failure: undefined,
    failures: 0,
    readAt: Date.now(),
  };
  const handlers: Handlers = {
    redraw: () => {
      render(panel, handlers);
    },
    manageUrl: () => chosenManageUrl(panel),
  };
  const reader = createReader(panel, handlers.redraw);
  const live = liveFor(panel, reader.read, handlers.redraw);
  /** The accounts again, then one read; a new account drops the old reads. */
  const load = (): void => {
    const before = panel.accountId;
    listAccounts(panel);
    if (panel.accountId === before) live.open();
    else live.switched();
  };
  view.refresh.on('click', () => {
    reader.saying((phrase) => view.announcer.text(say(phrase)));
    load();
  });
  view.sendNow.on('click', () => {
    act(panel, { action: 'send-now', accountId: panel.accountId }, (answer) => {
      tell(panel, sendPhrase(answer), answer.sending === true);
    });
  });
  view.more.on('click', () => {
    openMenu(panel, load);
  });
  view.accounts.on('change', () => {
    panel.accountId = asText(view.accounts.val());
    panel.openRows.clear();
    panel.overview = undefined;
    panel.status = undefined;
    live.switched();
  });
  return { view, load, live };
}

/** What add() set up, for remove() to undo. */
let added:
  | {
      readonly stop: () => void;
      readonly onDeploy: () => void;
      readonly onResize: () => void;
      readonly style: JQuery;
    }
  | undefined;

/** Adds the tab, its action and its listeners, once. */
function add(): void {
  if (added !== undefined) return;
  const sidebar = createSidebar();
  const style = $('<style/>', { id: STYLE_ID }).text(STYLE).appendTo('head');
  RED.sidebar.addTab({
    id: SIDEBAR_ID,
    label: tr('label'),
    name: tr('name'),
    iconClass: 'fa fa-home',
    content: sidebar.view.content,
    enableOnEdit: true,
    // Called before the tab is shown: read once it is.
    onchange: () => {
      window.setTimeout(sidebar.load, 0);
    },
  });
  RED.actions.add(ACTION_SHOW, () => {
    RED.sidebar.show(SIDEBAR_ID);
  });
  const onDeploy = (): void => {
    sidebar.load();
  };
  RED.events.on('deploy', onDeploy);
  // The sidebar was hidden or shown: subscribe only while it is shown.
  const onResize = sidebar.live.sync;
  RED.events.on('sidebar:resize', onResize);
  added = { stop: sidebar.live.stop, onDeploy, onResize, style };
}

/** Undoes add(): the palette no longer has the account node. */
function remove(): void {
  if (added === undefined) return;
  RED.sidebar.removeTab(SIDEBAR_ID);
  RED.actions.remove(ACTION_SHOW);
  RED.events.off('deploy', added.onDeploy);
  RED.events.off('sidebar:resize', added.onResize);
  added.stop();
  added.style.remove();
  added = undefined;
}

window.alexaSmartHomeV3Devices = { add, remove, model };
// Node-RED loads this script with the account node type, so the tab
// comes with it; onpaletteadd adds it again after the type is re-enabled.
if (typeof RED.sidebar === 'object') add();
