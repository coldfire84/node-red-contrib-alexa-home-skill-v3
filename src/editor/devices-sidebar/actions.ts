/*
 * The accounts, the permission to act, Send now, Clear and the More
 * menu.
 */

/** The account nodes, with the labels the editor gives them. */
function accountNodes(): { readonly id: string; readonly label: string }[] {
  const found: { id: string; label: string }[] = [];
  RED.nodes.eachConfig((node) => {
    const config = node as EditorNode;
    if (config.type !== ACCOUNT_TYPE) return;
    found.push({
      id: config.id,
      label: RED.utils.getNodeLabel(config, config.id),
    });
  });
  return found;
}

/** The label the editor gives an account node. */
const accountLabel = (accountId: string): string =>
  accountNodes().find(({ id }) => id === accountId)?.label ?? accountId;

/** Whether the editor's user may use Send now and Clear. */
function canWrite(): boolean {
  const check = RED.user?.hasPermission;
  return typeof check === 'function' ? check(WRITE_PERMISSION) : true;
}

/** The Manage devices page of the chosen account, if it has one. */
const chosenManageUrl = (panel: Panel): string | undefined =>
  manageUrl(
    (RED.nodes.node(panel.accountId) as { webapiurl?: unknown } | undefined)
      ?.webapiurl,
  );

/** Greys what cannot be used: without an account, or for a read-only user. */
function syncButtons(panel: Panel): void {
  const { view } = panel;
  const isOff = panel.accountId === '';
  view.refresh.prop('disabled', isOff);
  view.sendNow.prop('disabled', isOff || panel.isReadOnly);
  view.more.prop(
    'disabled',
    isOff || (panel.isReadOnly && chosenManageUrl(panel) === undefined),
  );
}

/** Lists the accounts, keeping the one chosen while it exists. */
function listAccounts(panel: Panel): void {
  const { view } = panel;
  const found = accountNodes();
  view.accounts.empty();
  for (const { id, label } of found) {
    $('<option/>', { value: id }).text(label).appendTo(view.accounts);
  }
  const isKnown = found.some(({ id }) => id === panel.accountId);
  if (!isKnown) {
    panel.accountId = found[0]?.id ?? '';
    panel.overview = undefined;
    panel.status = undefined;
  }
  view.accounts.val(panel.accountId).toggle(found.length > 1);
  view.accountName
    .text(found.length === 1 ? (found[0]?.label ?? '') : '')
    .toggle(found.length === 1);
  syncButtons(panel);
}

/** Says an action's outcome: a notification, and to screen readers. */
function tell(panel: Panel, phrase: Phrase, isGood: boolean): void {
  const text = say(phrase);
  RED.notify($('<span/>').text(text), {
    type: isGood ? 'success' : 'warning',
  });
  panel.view.announcer.text(text);
}

/**
 * Posts an action for an account; the answer counts only while that
 * account is still the one chosen.
 */
function act(
  panel: Panel,
  {
    action,
    accountId,
  }: { readonly action: string; readonly accountId: string },
  done: (answer: SendAnswer) => void,
): void {
  const isShown = (): boolean => panel.accountId === accountId;
  post(action, accountId)
    .done((answer: SendAnswer) => {
      if (isShown()) done(answer);
    })
    .fail((xhr: JQuery.jqXHR) => {
      if (!isShown()) return;
      if (xhr.status === HTTP_FORBIDDEN) panel.isReadOnly = true;
      const answer = xhr.responseJSON as SendAnswer | undefined;
      tell(
        panel,
        xhr.status === HTTP_CONFLICT && answer !== undefined
          ? sendPhrase(answer)
          : failurePhrase(xhr),
        false,
      );
      listAccounts(panel);
    });
}

/**
 * Asks before Clear, which cannot be undone, naming the account chosen
 * when it opened: that one is cleared, whatever is chosen meanwhile.
 */
function confirmClear(panel: Panel, load: () => void): void {
  const { accountId } = panel;
  const message = $('<p/>').text(
    tr('confirm.clear', { account: accountLabel(accountId) }),
  );
  const confirm = RED.notify(message, {
    modal: true,
    fixed: true,
    type: 'warning',
    buttons: [
      {
        text: tr('action.cancel'),
        click: () => {
          confirm.close();
        },
      },
      {
        text: tr('action.clear'),
        class: 'primary',
        click: () => {
          confirm.close();
          act(panel, { action: 'clear', accountId }, () => {
            tell(panel, { key: 'notice.cleared' }, true);
            load();
          });
        },
      },
    ],
  });
}

/** More: Manage devices and Clear, in Node-RED's menu (arrows, Escape). */
function openMenu(panel: Panel, load: () => void): void {
  const { more } = panel.view;
  const url = chosenManageUrl(panel);
  const options = [
    ...(url === undefined
      ? []
      : [
          {
            label: tr('action.manage'),
            onselect: () => {
              openPage(url);
            },
          },
        ]),
    ...(panel.isReadOnly
      ? []
      : [
          {
            label: tr('action.clearMenu'),
            onselect: () => {
              confirmClear(panel, load);
            },
          },
        ]),
  ];
  if (options.length === 0) return;
  more.attr('aria-expanded', 'true');
  const menu = RED.popover.menu({
    options,
    onclose: () => {
      more.attr('aria-expanded', 'false');
      more.trigger('focus');
    },
  });
  menu.show({
    target: more,
    align: 'left',
    offset: [(more.outerWidth() ?? 0) - 2, -1],
  });
  $('.red-ui-popover-panel:visible .red-ui-menu a').first().trigger('focus');
}
