/*
 * The DOM's building blocks: the style, elements, marks, the header and
 * the parts that keep focus. Every name goes in with .text().
 */

const ROOT = '.ashv3-devices';
const STYLE = [
  // Theme colours moved toward the main text colour: readable (4.5:1) in
  // the light and dark themes of Node-RED 4 and 5 alike.
  `${ROOT}{--ashv3-muted:color-mix(in srgb,var(--red-ui-secondary-text-color) 50%,var(--red-ui-primary-text-color));--ashv3-warn:color-mix(in srgb,var(--red-ui-text-color-warning) 55%,var(--red-ui-primary-text-color));--ashv3-ok:color-mix(in srgb,var(--red-ui-text-color-success) 75%,var(--red-ui-primary-text-color));--ashv3-err:color-mix(in srgb,var(--red-ui-text-color-error) 75%,var(--red-ui-primary-text-color));box-sizing:border-box;position:absolute;inset:0;overflow:hidden;display:flex;flex-direction:column;container-type:inline-size;font-size:13px;color:var(--red-ui-primary-text-color)}`,
  `${ROOT} *{box-sizing:border-box}`,
  `${ROOT} button{font:inherit}`,
  `${ROOT} .red-ui-sidebar-header{width:100%;display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px}`,
  `${ROOT}-account{flex:1 1 auto;min-width:0;display:flex;align-items:center}`,
  `${ROOT}-account select{flex:1 1 auto;min-width:0;width:auto;height:24px;padding:0 4px;margin:0;font-size:12px}`,
  `${ROOT}-account-name{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}`,
  `${ROOT}-tools{flex:0 0 auto;display:flex;gap:4px}`,
  `${ROOT}-tools .red-ui-sidebar-header-button{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 7px}`,
  `@container (max-width:240px){${ROOT}-send-label{display:none}}`,
  `${ROOT}-summary{padding:6px 10px;font-size:12px;line-height:18px;color:var(--ashv3-muted);border-bottom:1px solid var(--red-ui-secondary-border-color)}`,
  `${ROOT}-line{display:flex;align-items:baseline;gap:6px;min-width:0}`,
  `${ROOT}-line>span{min-width:0;overflow-wrap:anywhere}`,
  `${ROOT}-line strong{font-weight:600;color:var(--red-ui-primary-text-color)}`,
  `${ROOT}-line2{padding-left:16px;justify-content:space-between;flex-wrap:wrap}`,
  `${ROOT}-link{border:none;background:none;padding:0 2px;color:var(--red-ui-text-color-link);cursor:pointer;white-space:nowrap}`,
  `${ROOT}-link i{margin-left:3px}`,
  `${ROOT}-link[aria-expanded=true] i{transform:rotate(180deg)}`,
  `${ROOT}-details{display:grid;grid-template-columns:auto 1fr;column-gap:10px;row-gap:1px;margin:6px 0 2px 16px;font-size:11px;line-height:16px}`,
  `${ROOT}-details dt{font-weight:normal}`,
  `${ROOT}-details dd{margin:0;color:var(--red-ui-primary-text-color);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}`,
  `${ROOT}-note{grid-column:1 / 3;margin-top:3px}`,
  `${ROOT}-mark{flex:0 0 auto;width:12px;text-align:center;font-size:12px}`,
  `${ROOT}-mark.ok .fa,${ROOT}-mark.none .fa{font-size:9px;color:var(--ashv3-ok)}`,
  `${ROOT}-mark.none .fa{color:var(--ashv3-muted)}`,
  `${ROOT}-mark.warn{color:var(--ashv3-warn)}`,
  `${ROOT}-mark.err{color:var(--ashv3-err)}`,
  `${ROOT}-sr{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}`,
  `${ROOT}-alert{display:flex;align-items:flex-start;flex-wrap:wrap;gap:4px 8px;padding:5px 8px 5px 10px;font-size:12px;border-bottom:1px solid var(--red-ui-secondary-border-color);border-left:3px solid var(--ashv3-err);background:var(--red-ui-form-tips-background)}`,
  `${ROOT}-alert.warn{border-left-color:var(--ashv3-warn)}`,
  `${ROOT}-alert-text{flex:1 1 120px;min-width:0;overflow-wrap:anywhere}`,
  `${ROOT}-alert>${ROOT}-mark{margin-top:2px}`,
  `${ROOT}-alert ul{flex:1 1 100%;list-style:none;margin:0;padding:0}`,
  `${ROOT}-filter.red-ui-sidebar-header{justify-content:flex-start;padding:5px 8px}`,
  `${ROOT}-filter .button-group{display:inline-flex}`,
  `${ROOT}-filter .red-ui-sidebar-header-button-toggle{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;font-size:12px}`,
  // One scroll area: the list. Fixed parts keep their height; the list
  // is positioned so the hidden screen-reader texts stay inside it.
  `${ROOT}>*{flex:0 0 auto}`,
  `${ROOT}>${ROOT}-body{position:relative;flex:1 1 auto;min-height:0;overflow-y:auto}`,
  `${ROOT}-group{display:flex;width:100%;align-items:center;gap:6px;padding:5px 8px;border:none;border-bottom:1px solid var(--red-ui-secondary-border-color);background:var(--red-ui-palette-header-background, var(--red-ui-secondary-background));font-weight:600;font-size:12px;text-align:left;cursor:pointer;color:var(--red-ui-primary-text-color)}`,
  `${ROOT}-group .fa{width:12px;transition:transform .15s}`,
  `${ROOT}-group[aria-expanded=false] .fa{transform:rotate(-90deg)}`,
  `${ROOT}-count{margin-left:auto;font-weight:normal;color:var(--ashv3-muted);font-variant-numeric:tabular-nums}`,
  `${ROOT}-filter .selected ${ROOT}-count{color:inherit}`,
  `${ROOT} ul${ROOT}-list{list-style:none;margin:0;padding:0}`,
  `${ROOT}-list>li{border-bottom:1px solid var(--red-ui-secondary-border-color)}`,
  `${ROOT}-row{display:grid;grid-template-columns:12px minmax(0,1fr) auto auto;column-gap:6px;align-items:center;width:100%;padding:6px 10px;border:none;background:none;text-align:left;color:inherit}`,
  `button${ROOT}-row{cursor:pointer}`,
  `button${ROOT}-row:hover{background:var(--red-ui-list-item-background-hover, var(--red-ui-secondary-background-hover))}`,
  `${ROOT}-links{display:flex;gap:4px}`,
  `${ROOT}-links button{height:18px;padding:0 5px;border:1px solid var(--red-ui-secondary-border-color);border-radius:2px;background:var(--red-ui-secondary-background);font-size:11px;line-height:16px;color:var(--red-ui-primary-text-color);cursor:pointer}`,
  `${ROOT}-links button:hover{background:var(--red-ui-list-item-background-hover, var(--red-ui-secondary-background-hover))}`,
  // A narrow sidebar puts the links on a line of their own.
  `@container (max-width:240px){${ROOT}-links{grid-column:2 / 5;grid-row:3;margin-top:3px}}`,
  `${ROOT}-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`,
  `${ROOT}-age{font-size:11px;color:var(--ashv3-muted);white-space:nowrap;font-variant-numeric:tabular-nums}`,
  // Reasons stay in the muted text colour: the mark beside the name
  // carries the colour, and yellow text is hard to read on white.
  `${ROOT}-reason{grid-column:2 / 5;font-size:11px;line-height:16px;color:var(--ashv3-muted);overflow-wrap:anywhere}`,
  `${ROOT}-plain{padding:6px 10px 6px 28px}`,
  `${ROOT}-empty{padding:20px 16px;text-align:center;color:var(--ashv3-muted);font-size:12px;line-height:18px}`,
  `${ROOT}-empty strong{display:block;color:var(--red-ui-primary-text-color);font-size:13px;margin-bottom:2px}`,
  `${ROOT}-empty .red-ui-button{margin-top:10px}`,
  `${ROOT} button:focus-visible{outline:2px solid var(--red-ui-form-input-focus-color, #4a90d9);outline-offset:-2px}`,
].join('');

/** An element with a class and, if given, a text. */
const el = (tag: string, name: string, text?: string): JQuery => {
  const made = $(`<${tag}/>`, {
    class: name === '' ? undefined : `ashv3-devices-${name}`,
  });
  return text === undefined ? made : made.text(text);
};

/** A plain button. */
const buttonOf = (name: string, key?: string): JQuery =>
  $('<button/>', {
    type: 'button',
    class: `ashv3-devices-${name}`,
    [KEY]: key,
  });

/** An icon, hidden from screen readers. */
const icon = (name: string): JQuery =>
  $('<i/>', { class: `fa ${name}`, 'aria-hidden': 'true' });

const MARK_ICONS: Readonly<Record<string, string>> = {
  ok: 'fa-circle',
  none: 'fa-circle',
  warn: 'fa-exclamation-triangle',
  err: 'fa-times-circle',
};

/** A mark: a distinct symbol, with its meaning for screen readers. */
function markOfKind(kind: string, isSpoken: boolean): JQuery {
  const mark = el('span', `mark ${kind}`);
  const name = MARK_ICONS[kind];
  if (name === undefined) return mark;
  mark.append(icon(name));
  if (isSpoken) {
    const meaning = tr(`mark.${kind}`);
    mark.attr('title', meaning).append(el('span', 'sr', meaning));
  }
  return mark;
}

/** A button in the sidebar's header, with its name for screen readers. */
function headerButton(iconName: string, name: string, label?: string): JQuery {
  const made = $('<button/>', {
    type: 'button',
    class: 'red-ui-sidebar-header-button',
    'aria-label': name,
    title: name,
  }).append(icon(iconName));
  if (label !== undefined) {
    made.append(el('span', 'send-label', label));
  }
  return made;
}

let uniqueIds = 0;
/** An ID for aria-controls. */
const newId = (): string => {
  uniqueIds += 1;
  return `${SIDEBAR_ID}-${String(uniqueIds)}`;
};

/** The sidebar's elements that stay; the rest is drawn by render(). */
function createView() {
  const content = el('div', '').addClass('ashv3-devices');
  const header = $('<div/>', { class: 'red-ui-sidebar-header' }).appendTo(
    content,
  );
  const account = el('div', 'account').appendTo(header);
  const accounts = $('<select/>', { 'aria-label': tr('account') }).appendTo(
    account,
  );
  const accountName = el('span', 'account-name').appendTo(account);
  const refresh = headerButton('fa-refresh', tr('action.refresh'));
  const sendNow = headerButton(
    'fa-paper-plane',
    tr('action.sendNow'),
    tr('action.sendNow'),
  );
  const more = headerButton('fa-ellipsis-h', tr('action.more')).attr({
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
  });
  el('div', 'tools').append(refresh, sendNow, more).appendTo(header);
  const summary = el('div', 'summary').appendTo(content);
  const alerts = el('div', '').appendTo(content);
  const filter = $('<div/>', {
    class: 'red-ui-sidebar-header ashv3-devices-filter',
  }).appendTo(content);
  const body = el('div', 'body').appendTo(content);
  const announcer = el('div', 'sr')
    .attr({ role: 'status', 'aria-live': 'polite' })
    .appendTo(content);
  return {
    content,
    accounts,
    accountName,
    refresh,
    sendNow,
    more,
    summary,
    alerts,
    filter,
    body,
    announcer,
  };
}

type View = ReturnType<typeof createView>;

/** What the sidebar holds between reads, for the account chosen. */
interface Panel {
  readonly view: View;
  accountId: string;
  isReadOnly: boolean;
  filter: 'all' | 'problems';
  isDetailsOpen: boolean;
  isBridgeOpen: boolean;
  isElsewhereOpen: boolean;
  isMissingOpen: boolean;
  overview: Overview | undefined;
  status: Status | undefined;
  /** Why the last read failed; undefined once one works. */
  failure: Phrase | undefined;
  failures: number;
  /** When, on the browser's clock, the status was read or last aged. */
  readAt: number;
}

/** What the drawn parts call back. */
interface Handlers {
  readonly redraw: () => void;
  readonly manageUrl: () => string | undefined;
}

const reveal = (node: NodeRef) => (): void => {
  RED.view.reveal(node.id);
};

const openPage = (url: string): void => {
  window.open(url, '_blank', 'noopener,noreferrer');
};

/** The element with the key, inside the content, if any has focus. */
function focusedKey(content: JQuery): string | undefined {
  const active = document.activeElement;
  if (active === null || !$.contains(content[0] as Element, active)) {
    return undefined;
  }
  return active.getAttribute(KEY) ?? undefined;
}

function refocus(content: JQuery, key: string | undefined): void {
  if (key === undefined) return;
  content
    .find(`[${KEY}]`)
    .filter((_index, node) => node.getAttribute(KEY) === key)
    .first()
    .trigger('focus');
}

/** A disclosure button: it says whether what it controls is open. */
function disclosure(button: JQuery, isOpen: boolean, controls: JQuery): JQuery {
  const id = newId();
  controls.attr('id', id).toggle(isOpen);
  return button.attr({
    'aria-expanded': String(isOpen),
    'aria-controls': id,
  });
}
