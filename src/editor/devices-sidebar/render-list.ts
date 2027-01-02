/*
 * Drawing the list: rows, groups, Problems and the empty states, and
 * render(), which draws everything below the header.
 */

/** A device's name, or its ID when it has none. */
const nameOf = (row: Row): string =>
  row.device.name === '' ? row.device.endpointId : row.device.name;

/** The age of the device's last report, or an en dash before the first. */
const ageOf = (row: Row, now: number): string => {
  const at = row.kept?.lastReportAt ?? null;
  return row.mark === 'none' || at === null ? '–' : say(agePhrase(now, at));
};

/** The two links of a device with a command node and a state node. */
function nodeLinks(row: Row, nodes: readonly [NodeRef, NodeRef]): JQuery {
  const links = el('span', 'links');
  for (const [kind, node] of [
    ['command', nodes[0]],
    ['state', nodes[1]],
  ] as const) {
    const label = tr('action.showKind', {
      kind: tr(`kind.${kind}`),
      name: nameOf(row),
    });
    buttonOf('link-node', `${kind}:${node.id}`)
      .attr({ 'aria-label': label, title: label })
      .text(tr(`kind.${kind}`))
      .on('click', reveal(node))
      .appendTo(links);
  }
  return links;
}

/**
 * One device on this bridge, on one line: its mark, its name and the age
 * of its last report, with one line below: the reason for a problem, else
 * its state. The row shows its node on the canvas; with a command node and
 * a state node, the row has a link to each instead.
 */
function deviceItem(row: Row, usage: Usage, now: number): JQuery {
  const command = usage.commands.get(row.id)?.[0];
  const state = usage.states.get(row.id)?.[0];
  const only = command ?? state;
  const hasBoth = command !== undefined && state !== undefined;
  const line =
    only === undefined || hasBoth
      ? el('div', 'row')
      : buttonOf('row', `row:${row.id}`)
          .attr('title', tr('action.showOnCanvas'))
          .on('click', reveal(only));
  line.append(
    markOfKind(row.mark, true),
    el('span', 'name', nameOf(row)),
    hasBoth ? nodeLinks(row, [command, state]) : $('<span/>'),
    el('span', 'age', ageOf(row, now)),
  );
  const below = row.reason === undefined ? stateText(row) : say(row.reason);
  if (below !== undefined) line.append(el('span', 'reason', below));
  return $('<li/>').append(line);
}

/** A node whose device is not on the account, under Problems. */
const missingItem = (node: NodeRef): JQuery =>
  $('<li/>').append(
    buttonOf('row', `missing:${node.id}`)
      .attr('title', tr('action.showOnCanvas'))
      .append(
        markOfKind('warn', true),
        el('span', 'name', node.name),
        $('<span/>'),
        el('span', 'age', ''),
        el('span', 'reason', tr('reason.missing')),
      )
      .on('click', reveal(node)),
  );

/** A folding group of rows, with its name and count. */
function groupOf(
  {
    name,
    count,
    isOpen,
    toggle,
  }: {
    readonly name: string;
    readonly count: number;
    readonly isOpen: boolean;
    readonly toggle: () => void;
  },
  list: JQuery,
): JQuery[] {
  const header = disclosure(
    buttonOf('group', `group:${name}`).append(
      icon('fa-angle-down'),
      $('<span/>').text(name),
      el('span', 'count', String(count)),
    ),
    isOpen,
    list,
  ).on('click', toggle);
  return [header, list];
}

/** A message in place of the list, with an optional button. */
function emptyBlock(
  title: string,
  detail?: string,
  action?: { readonly label: string; readonly run: () => void },
): JQuery {
  const block = el('div', 'empty').append(
    title === '' ? [] : $('<strong/>').text(title),
  );
  if (detail !== undefined) block.append($('<span/>').text(detail));
  if (action !== undefined) {
    block.append(
      $('<div/>').append(
        $('<button/>', {
          type: 'button',
          class: SMALL_BUTTON,
          [KEY]: 'empty-action',
        })
          .text(action.label)
          .on('click', action.run),
      ),
    );
  }
  return block;
}

/** The list under All: this bridge's devices, then the rest, folded. */
function allList(
  panel: Panel,
  rows: ReturnType<typeof rowsOf>,
  context: {
    readonly usage: Usage;
    readonly now: number;
    readonly handlers: Handlers;
  },
): JQuery[] {
  const { handlers } = context;
  const bridge = $('<ul/>', { class: LIST_CLASS }).append(
    rows.onBridge.map((row) => deviceItem(row, context.usage, context.now)),
  );
  const elsewhere = $('<ul/>', { class: LIST_CLASS }).append(
    rows.elsewhere.map((row) =>
      $('<li/>', { class: 'ashv3-devices-plain' }).text(nameOf(row)),
    ),
  );
  return [
    ...groupOf(
      {
        name: tr('group.bridge'),
        count: rows.onBridge.length,
        isOpen: panel.isBridgeOpen,
        toggle: () => {
          panel.isBridgeOpen = !panel.isBridgeOpen;
          handlers.redraw();
        },
      },
      bridge,
    ),
    ...groupOf(
      {
        name: tr('group.elsewhere'),
        count: rows.elsewhere.length,
        isOpen: panel.isElsewhereOpen,
        toggle: () => {
          panel.isElsewhereOpen = !panel.isElsewhereOpen;
          handlers.redraw();
        },
      },
      elsewhere,
    ),
  ];
}

/** Under Problems: the nodes with a missing device, then the devices. */
function problemsList(
  onBridge: readonly Row[],
  context: {
    readonly usage: Usage;
    readonly now: number;
    readonly handlers: Handlers;
    readonly missing: readonly NodeRef[];
  },
): JQuery {
  const problems = onBridge.filter(({ mark }) => mark === 'warn');
  if (problems.length + context.missing.length === 0) {
    return emptyBlock('', tr('empty.noProblems'));
  }
  return $('<ul/>', { class: LIST_CLASS }).append(
    context.missing.map(missingItem),
    problems.map((row) => deviceItem(row, context.usage, context.now)),
  );
}

/** No devices: no list yet, or an empty one, with Manage devices. */
function emptyList(overview: Overview, handlers: Handlers): JQuery {
  if (overview.listFetchedAt === null)
    return emptyBlock('', tr('empty.noList'));
  const url = handlers.manageUrl();
  const action =
    url === undefined
      ? undefined
      : {
          label: tr('action.manage'),
          run: () => {
            openPage(url);
          },
        };
  return emptyBlock(tr('empty.noDevices'), tr('empty.noDevicesDetail'), action);
}

/** The list, or why there is none. */
function renderBody(
  panel: Panel,
  {
    usage,
    missing,
    handlers,
  }: {
    readonly usage: Usage;
    readonly missing: readonly NodeRef[];
    readonly handlers: Handlers;
  },
): void {
  const { body } = panel.view;
  body.empty();
  const { overview, status } = panel;
  if (panel.accountId === '') {
    body.append(emptyBlock(tr('empty.noAccount'), tr('empty.noAccountDetail')));
    return;
  }
  if (overview === undefined || status === undefined) {
    body.append(emptyBlock('', say(panel.failure ?? { key: 'empty.loading' })));
    return;
  }
  const rows = rowsOf(overview, usage);
  const context = { usage, now: status.now, handlers };
  if (panel.filter === 'problems') {
    body.append(problemsList(rows.onBridge, { ...context, missing }));
  } else if (overview.devices.length === 0) {
    body.append(emptyList(overview, handlers));
  } else {
    body.append(allList(panel, rows, context));
    const hidden = overview.deviceCount - overview.devices.length;
    if (hidden > 0)
      body.append(el('div', 'plain', tr('moreDevices', { count: hidden })));
  }
}

/** The editor's nodes, saved or not. */
function editorNodes(): EditorNode[] {
  const nodes: EditorNode[] = [];
  RED.nodes.eachNode((node) => {
    nodes.push(node as EditorNode);
  });
  return nodes;
}

/** Draws everything below the header from what the panel holds. */
function render(panel: Panel, handlers: Handlers): void {
  const { view, overview } = panel;
  const key = focusedKey(view.content);
  const scrolled = view.body.scrollTop() ?? 0;
  const usage = usageOf(editorNodes(), panel.accountId);
  const missing =
    overview === undefined ? [] : missingNodes(usage, overview.missing);
  const rows = overview === undefined ? undefined : rowsOf(overview, usage);
  const problems =
    (rows?.onBridge.filter(({ mark }) => mark === 'warn').length ?? 0) +
    missing.length;
  renderSummary(panel, rows?.onBridge.length ?? 0, handlers);
  renderAlerts(panel, missing, handlers);
  renderFilter(panel, problems, handlers);
  renderBody(panel, { usage, missing, handlers });
  view.body.scrollTop(scrolled);
  refocus(view.content, key);
}
