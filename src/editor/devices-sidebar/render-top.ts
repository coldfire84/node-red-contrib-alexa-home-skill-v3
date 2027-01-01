/*
 * Drawing the top of the panel: the summary, the bars above the filter,
 * and the filter.
 */

/** The summary: the connection, the commands, and Details. */
function renderSummary(panel: Panel, here: number, handlers: Handlers): void {
  const { summary } = panel.view;
  const { status } = panel;
  summary.empty().toggle(status !== undefined);
  if (status === undefined) return;
  const line = connectionLine(status);
  const first = el('span', '').append($('<strong/>').text(say(line.main)));
  if (line.extra !== undefined)
    first.append($('<span/>').text(` · ${say(line.extra)}`));
  el('div', 'line')
    .append(markOfKind(line.mark, false), first)
    .appendTo(summary);
  const details = $('<dl/>', { class: 'ashv3-devices-details' });
  for (const { label, value } of detailLines(status, here, Date.now())) {
    details.append($('<dt/>').text(label), $('<dd/>').text(value));
  }
  details.append(el('span', 'note', say(answerPhrases(status.stats).note)));
  const toggle = disclosure(
    buttonOf('link', 'details').append(
      $('<span/>').text(tr('action.details')),
      icon('fa-angle-down'),
    ),
    panel.isDetailsOpen,
    details,
  ).on('click', () => {
    panel.isDetailsOpen = !panel.isDetailsOpen;
    handlers.redraw();
  });
  el('div', 'line line2')
    .append(el('span', '', say(secondLine(status))), toggle)
    .appendTo(summary);
  summary.append(details);
}

/** A bar above the filter, for what stays wrong until it is dealt with. */
const alertBar = (kind: 'err' | 'warn', text: string): JQuery =>
  el('div', 'alert')
    .addClass(kind)
    .append(markOfKind(kind, false), el('span', 'alert-text', text));

/** The bar for the nodes whose device is not on the account. */
function missingBar(
  panel: Panel,
  missing: readonly NodeRef[],
  handlers: Handlers,
): JQuery {
  const bar = alertBar('err', tr('alert.missing', { count: missing.length }));
  const [only] = missing;
  if (missing.length === 1 && only !== undefined) {
    return bar.append(
      $('<button/>', {
        type: 'button',
        class: SMALL_BUTTON,
        [KEY]: 'missing-show',
      })
        .text(tr('action.showNode'))
        .on('click', reveal(only)),
    );
  }
  const list = $('<ul/>').append(
    missing.map((node) =>
      $('<li/>').append(
        buttonOf('node', `missing-node:${node.id}`)
          .append(icon('fa-crosshairs'), $('<span/>').text(node.name))
          .on('click', reveal(node)),
      ),
    ),
  );
  const toggle = disclosure(
    $('<button/>', {
      type: 'button',
      class: SMALL_BUTTON,
      [KEY]: 'missing-show',
    }).text(tr('action.showNodes')),
    panel.isMissingOpen,
    list,
  ).on('click', () => {
    panel.isMissingOpen = !panel.isMissingOpen;
    handlers.redraw();
  });
  return bar.append(toggle, list);
}

/** The bars: failed reads, a failed list fetch, read only, missing nodes. */
function renderAlerts(
  panel: Panel,
  missing: readonly NodeRef[],
  handlers: Handlers,
): void {
  const { alerts } = panel.view;
  alerts.empty();
  const { status, failure } = panel;
  if (failure !== undefined && panel.overview !== undefined) {
    alerts.append(alertBar('err', say(failure)));
  }
  if (status !== undefined && status.listFailedAt !== null) {
    alerts.append(
      alertBar(
        'err',
        tr('alert.listFailed', {
          age: say(agePhrase(status.now, status.listFailedAt)),
        }),
      ),
    );
  }
  if (panel.isReadOnly) alerts.append(alertBar('warn', tr('notice.readOnly')));
  if (missing.length > 0) alerts.append(missingBar(panel, missing, handlers));
}

/** All or Problems, as the Configuration nodes sidebar's toggle. */
function renderFilter(
  panel: Panel,
  problems: number,
  handlers: Handlers,
): void {
  const { filter } = panel.view;
  filter.empty().toggle(panel.overview !== undefined);
  const group = $('<span/>', {
    class: 'button-group',
    role: 'group',
    'aria-label': tr('filter.label'),
  }).appendTo(filter);
  for (const choice of ['all', 'problems'] as const) {
    const isOn = panel.filter === choice;
    const button = $('<button/>', {
      type: 'button',
      class: 'red-ui-sidebar-header-button-toggle',
      'aria-pressed': String(isOn),
      [KEY]: `filter-${choice}`,
    })
      .toggleClass('selected', isOn)
      .append($('<span/>').text(tr(`filter.${choice}`)))
      .on('click', () => {
        panel.filter = choice;
        handlers.redraw();
      })
      .appendTo(group);
    if (choice === 'problems' && problems > 0) {
      button.append(el('span', 'count', String(problems)));
    }
  }
}
