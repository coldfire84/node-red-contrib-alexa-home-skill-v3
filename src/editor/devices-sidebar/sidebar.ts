/*
 * The sidebar itself: the tab, its polling, and add() and remove(), which
 * come and go with the account node type (alexa.html).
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
};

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
  };
  const handlers: Handlers = {
    redraw: () => {
      render(panel, handlers);
    },
    manageUrl: () => chosenManageUrl(panel),
  };
  const { loadDevices, poll } = createReader(panel, handlers.redraw);
  const load = (): void => {
    loadDevices();
  };
  view.refresh.on('click', () => {
    loadDevices((phrase) => view.announcer.text(say(phrase)));
  });
  view.sendNow.on('click', () => {
    act(panel, { action: 'send-now', accountId: panel.accountId }, (answer) => {
      tell(panel, sendPhrase(answer), answer.sending === true);
      setTimeout(load, AFTER_SEND_MS);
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
    load();
  });
  return { view, load, poll, panel };
}

/** What add() set up, for remove() to undo. */
let added:
  | {
      readonly stop: () => void;
      readonly onDeploy: () => void;
      readonly style: JQuery;
    }
  | undefined;

/**
 * Reads the status every STATUS_INTERVAL_MS while the tab is open (none
 * while it is hidden), waiting longer after each failure in a row.
 */
function startPolling(sidebar: ReturnType<typeof createSidebar>): () => void {
  let timer: number | undefined;
  const tick = (): void => {
    if (sidebar.view.content.is(':visible')) sidebar.poll();
    timer = window.setTimeout(tick, nextDelay(sidebar.panel.failures));
  };
  timer = window.setTimeout(tick, STATUS_INTERVAL_MS);
  return () => {
    window.clearTimeout(timer);
  };
}

/** Adds the tab, its action, its deploy listener and its timer, once. */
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
    onchange: sidebar.load,
  });
  RED.actions.add(ACTION_SHOW, () => {
    RED.sidebar.show(SIDEBAR_ID);
  });
  const onDeploy = (): void => {
    sidebar.load();
  };
  RED.events.on('deploy', onDeploy);
  added = { stop: startPolling(sidebar), onDeploy, style };
}

/** Undoes add(): the palette no longer has the account node. */
function remove(): void {
  if (added === undefined) return;
  RED.sidebar.removeTab(SIDEBAR_ID);
  RED.actions.remove(ACTION_SHOW);
  RED.events.off('deploy', added.onDeploy);
  added.stop();
  added.style.remove();
  added = undefined;
}

window.alexaSmartHomeV3Devices = { add, remove, model };
// Node-RED loads this script with the account node type, so the tab
// comes with it; onpaletteadd adds it again after the type is re-enabled.
if (typeof RED.sidebar === 'object') add();
