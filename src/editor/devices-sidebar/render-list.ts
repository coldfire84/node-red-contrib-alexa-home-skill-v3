/*
 * Drawing the list: rows, their details, groups, Problems and the empty
 * states, and render(), which draws everything below the header.
 */

/** A line of a row's details: an icon and a text. */
const detailLine = (iconName: string, text: string): JQuery =>
  $('<li/>').append(icon(iconName), $('<span/>').text(text));

/** The node buttons of a row's details: each shows its node. */
function nodeItems(row: Row, usage: Usage): JQuery[] {
  const nodes = [
    ...(usage.commands.get(row.id) ?? []).map((node) => ({
      node,
      kind: 'command',
      iconName: 'fa-sign-in',
    })),
    ...(usage.states.get(row.id) ?? []).map((node) => ({
      node,
      kind: 'state',
      iconName: 'fa-sign-out',
    })),
  ];
  return nodes.map(({ node, kind, iconName }) =>
    $('<li/>').append(
      buttonOf('node', `node:${node.id}`)
        .attr('title', tr('action.showOnCanvas'))
        .append(
          icon(iconName),
          $('<span/>').text(node.name),
          el('span', 'kind', tr(`kind.${kind}`)),
        )
        .on('click', reveal(node)),
    ),
  );
}

/** The open part of a row: the type, its nodes, what is kept. */
function rowDetail(row: Row, usage: Usage): JQuery {
  const detail = $('<ul/>', { class: 'ashv3-devices-detail' });
  const { type } = row.device;
  if (type !== '') {
    detail.append(
      detailLine(
        'fa-tag',
        tr(`type.${type}`, { defaultValue: typeWord(type) }),
      ),
    );
  }
  detail.append(nodeItems(row, usage));
  if (
    !usage.states.has(row.id) &&
    usage.hasMessageDevice &&
    row.kept !== undefined &&
    !row.kept.fromServiceOnly
  ) {
    detail.append(detailLine('fa-sign-out', tr('fromMessages')));
  }
  if (row.kept !== undefined && row.kept.properties.length > 0) {
    detail.append(
      detailLine(
        'fa-history',
        tr('lastKnown', { properties: propertyWords(row.kept.properties) }),
      ),
    );
  }
  return detail;
}

/** One device on this bridge: a button that opens its details. */
function deviceItem(
  panel: Panel,
  row: Row,
  {
    usage,
    now,
    handlers,
  }: {
    readonly usage: Usage;
    readonly now: number;
    readonly handlers: Handlers;
  },
): JQuery {
  const isOpen = panel.openRows.has(row.id);
  const at = row.kept?.lastReportAt ?? null;
  const button = buttonOf('row', `row:${row.id}`).append(
    icon('fa-angle-right ashv3-devices-chevron'),
    markOfKind(row.mark, true),
    el(
      'span',
      'name',
      row.device.name === '' ? row.device.endpointId : row.device.name,
    ),
    el(
      'span',
      'age',
      at === null || row.kept?.fromServiceOnly === true
        ? ''
        : say(agePhrase(now, at)),
    ),
  );
  if (row.reason !== undefined) {
    button.append(el('span', 'reason', say(row.reason)).addClass(row.mark));
  }
  const detail = rowDetail(row, usage);
  disclosure(button, isOpen, detail).on('click', () => {
    if (panel.openRows.has(row.id)) panel.openRows.delete(row.id);
    else panel.openRows.add(row.id);
    handlers.redraw();
  });
  return $('<li/>').append(button, detail);
}

/** A node whose device is not on the account, under Problems. */
const missingItem = (node: NodeRef): JQuery =>
  $('<li/>').append(
    buttonOf('row', `missing:${node.id}`)
      .attr('title', tr('action.showOnCanvas'))
      .append(
        $('<span/>'),
        markOfKind('err', true),
        el('span', 'name', node.name),
        el('span', 'age', ''),
        el('span', 'reason', tr('reason.missing')).addClass('err'),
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
    rows.onBridge.map((row) => deviceItem(panel, row, context)),
  );
  const elsewhere = $('<ul/>', { class: LIST_CLASS }).append(
    rows.elsewhere.map((row) =>
      $('<li/>', { class: 'ashv3-devices-plain' }).text(
        row.device.name === '' ? row.device.endpointId : row.device.name,
      ),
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
  panel: Panel,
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
    problems.map((row) => deviceItem(panel, row, context)),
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
    body.append(problemsList(panel, rows.onBridge, { ...context, missing }));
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
