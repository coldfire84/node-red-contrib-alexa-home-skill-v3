/*
 * The editor's account check and device picker, shared by the dialogs of
 * the account, command and state nodes (alexa.html). Runs in the browser:
 * built to resources/alexa-editor.js, which Node-RED serves at
 * resources/node-red-contrib-alexa-smart-home/alexa-editor.js. Everything
 * stays inside one function, so nothing but window.alexaSmartHomeV3 is
 * added to the editor's globals.
 */

(() => {
  /** What the account check sends: the settings the editor holds. */
  interface AccountRequest {
    id: string;
    username?: string;
    password?: string;
    webapi?: string;
  }

  interface Device {
    readonly endpointId?: unknown;
    readonly friendlyName?: unknown;
  }

  /** A device option: its endpoint ID and the name shown. */
  interface Choice {
    readonly value: string;
    readonly text: string;
  }

  interface CheckResult {
    readonly count: number;
    readonly devices: readonly Device[];
  }

  /** An account node as the editor holds it. */
  interface AccountConfigNode {
    readonly changed?: boolean;
    readonly webapiurl?: unknown;
    readonly credentials?: {
      readonly username?: unknown;
      readonly password?: unknown;
    };
  }

  /** A command or state node being edited. */
  interface DeviceNode {
    device?: unknown;
    name?: unknown;
  }

  type StatusKind = 'ok' | 'failed' | undefined;

  const STATUS_ICONS = {
    ok: 'fa fa-check',
    failed: 'fa fa-exclamation-triangle',
  } as const;

  /**
   * A field from the device list or a saved node as text: a string or a
   * number as written, anything else as nothing.
   */
  function asText(value: unknown): string {
    if (typeof value === 'string') return value;
    if (typeof value === 'number') return String(value);
    return '';
  }

  /** Node-RED's stand-in for a stored password (4.1 and 5). */
  const STORED_PASSWORD = '__PWRD__';
  const HTTP_UNAUTHORISED = 401;
  const HTTP_FORBIDDEN = 403;

  /** Signs in with the given settings; answers with the devices. */
  function check(request: AccountRequest): JQuery.jqXHR<CheckResult> {
    return $.ajax({
      url: 'alexa-smart-home-v3/check-account',
      type: 'POST',
      contentType: 'application/json',
      data: JSON.stringify(request),
      dataType: 'json',
      processData: false,
    });
  }

  const configNode = (id: string): AccountConfigNode | undefined =>
    RED.nodes.node(id) as AccountConfigNode | undefined;

  /**
   * The check for an account node as the editor holds it, deployed or not.
   * Without the password, the runtime uses the deployed account's.
   */
  function requestFor(id: string): AccountRequest {
    const config = configNode(id) ?? {};
    const credentials = config.credentials ?? {};
    const request: AccountRequest = { id };
    if (typeof config.webapiurl === 'string') request.webapi = config.webapiurl;
    if (typeof credentials.username === 'string') {
      request.username = credentials.username;
    }
    if (
      typeof credentials.password === 'string' &&
      credentials.password !== STORED_PASSWORD
    ) {
      request.password = credentials.password;
    }
    return request;
  }

  /** Whether the editor holds settings the runtime does not have yet. */
  function isUndeployed(id: string): boolean {
    const config = configNode(id);
    const password = config?.credentials?.password;
    return (
      config?.changed === true ||
      (typeof password === 'string' && password !== STORED_PASSWORD)
    );
  }

  function countText(count: number): string {
    if (count === 0) {
      return 'No devices yet. Add them on the service website.';
    }
    return count === 1 ? '1 device' : `${String(count)} devices`;
  }

  /** A failed check, in plain words. */
  function reason(xhr: JQuery.jqXHR): string {
    const answer = xhr.responseJSON as { message?: unknown } | undefined;
    if (xhr.status === HTTP_UNAUTHORISED || xhr.status === HTTP_FORBIDDEN) {
      return "You don't have permission to check accounts.";
    }
    if (typeof answer?.message === 'string') return answer.message;
    if (xhr.status === 0) return 'Node-RED did not answer. Try again.';
    return `Could not check the account (HTTP ${String(xhr.status)}).`;
  }

  /** Shows a status line as text; kind is "ok", "failed" or nothing. */
  function showStatus(
    element: JQuery,
    message: string,
    kind?: StatusKind,
  ): void {
    const icon = kind === undefined ? undefined : STATUS_ICONS[kind];
    element.empty();
    if (icon !== undefined) {
      element.append($('<i/>', { class: icon, 'aria-hidden': 'true' }), ' ');
    }
    element.append($('<span/>').text(message));
    element.css(
      'color',
      kind === 'failed' ? 'var(--red-ui-text-color-error, #d00)' : '',
    );
  }

  /** The account dialog's Check account button. */
  function prepareAccountCheck(nodeId: string): void {
    const checkButton = $('#node-config-check-account');
    const checkResult = $('#node-config-check-result');
    checkButton.on('click', () => {
      const request: AccountRequest = { id: nodeId };
      const username = $('#node-config-input-username').val();
      const webapi = $('#node-config-input-webapiurl').val();
      const password = $('#node-config-input-password').val();
      if (typeof username === 'string') request.username = username;
      if (typeof webapi === 'string') request.webapi = webapi;
      // Without the password, the runtime uses the deployed account's.
      if (typeof password === 'string' && password !== STORED_PASSWORD) {
        request.password = password;
      }
      checkButton.prop('disabled', true);
      // The result's row stays hidden until there is something to say.
      $('#node-config-check-result-row').show();
      showStatus(checkResult, 'Checking…');
      check(request)
        .done((result) => {
          showStatus(
            checkResult,
            `Signed in. ${countText(result.count)}`,
            'ok',
          );
        })
        .fail((xhr) => {
          showStatus(checkResult, reason(xhr), 'failed');
        })
        .always(() => {
          checkButton.prop('disabled', false);
        });
    });
  }

  /** Sorted by name as people read it: case and accents ignored, numbers in order. */
  const byName = (left: Device, right: Device): number =>
    asText(left.friendlyName).localeCompare(
      asText(right.friendlyName),
      undefined,
      { numeric: true, sensitivity: 'base' },
    );

  /** The device picker's list: the devices, and the saved one kept. */
  function deviceList(node: DeviceNode, select: JQuery) {
    // Shows the device to keep even when the list is empty or lacks it, so
    // the dialog keeps it (and its name) until another one is chosen.
    const keepDevice = ({ value, text }: Choice): void => {
      if (value === '') return;
      const known = select
        .find('option')
        .filter((_index, option) => $(option).val() === value);
      if (known.length === 0) {
        $('<option/>', { value, text: text === '' ? value : text }).appendTo(
          select,
        );
      }
      select.val(value);
    };
    const saved = (): Choice => ({
      value: asText(node.device),
      text: typeof node.name === 'string' ? node.name : '',
    });
    /**
     * Lists the devices, keeping the device chosen in the dialog (on a
     * refresh) or else the saved one.
     */
    return (devices: unknown, keep: Choice = saved()): void => {
      select.find('option').remove();
      // Entries that are not objects are left out rather than break the list.
      const sorted = (Array.isArray(devices) ? (devices as unknown[]) : [])
        .filter(
          (device): device is Device =>
            typeof device === 'object' && device !== null,
        )
        .sort(byName);
      for (const device of sorted) {
        // Endpoint IDs are kept as strings: they need not be numbers.
        $('<option/>', {
          value: asText(device.endpointId),
          text: asText(device.friendlyName),
        }).appendTo(select);
      }
      keepDevice(keep);
    };
  }

  /** The picker's controls. */
  function pickerControls() {
    return {
      select: $('#node-input-device'),
      button: $('#node-input-device-refresh'),
      retry: $('#node-input-device-retry'),
      status: $('#node-input-device-status'),
    };
  }

  /** The device chosen in the dialog's list. */
  function chosenDevice(select: JQuery): Choice {
    return {
      value: asText(select.val()),
      text: select.find('option:selected').text(),
    };
  }

  /** The selected account node's ID, or '' when none is chosen. */
  function selectedAccount(): string {
    const id = $('#node-input-conf').val();
    return typeof id === 'string' && id !== '_ADD_' ? id : '';
  }

  /**
   * The picker's status line and refresh button, and which request is the
   * latest: answers to an earlier request are ignored once another has
   * started.
   */
  function pickerRequests(controls: ReturnType<typeof pickerControls>) {
    const { button, retry, status } = controls;
    let latest = 0;
    const setStatus = (message: string, kind?: StatusKind): void => {
      showStatus(status, message, kind);
      retry.toggle(kind === 'failed');
    };
    return {
      setStatus,
      isLatest: (request: number): boolean => request === latest,
      /** No account chosen: nothing to load. */
      idle(): void {
        latest += 1;
        setStatus('Choose an account first.');
        button.prop('disabled', true);
      },
      loading(): number {
        latest += 1;
        setStatus('Loading devices…');
        button.prop('disabled', true);
        return latest;
      },
      done(request: number): void {
        if (request === latest) button.prop('disabled', false);
      },
    };
  }

  /** The device picker of the command and state nodes' dialogs. */
  function prepareDevicePicker(node: DeviceNode): void {
    const controls = pickerControls();
    const { select, button, retry } = controls;
    const show = deviceList(node, select);
    const requests = pickerRequests(controls);

    // Signs in with the settings the editor holds for the account.
    const checkAccount = (id: string, keep?: () => Choice): void => {
      const request = requests.loading();
      check(requestFor(id))
        .done((result) => {
          if (!requests.isLatest(request)) return;
          show(result.devices, keep?.());
          requests.setStatus(countText(result.count));
        })
        .fail((xhr) => {
          if (!requests.isLatest(request)) return;
          show([], keep?.());
          requests.setStatus(reason(xhr), 'failed');
        })
        .always(() => {
          requests.done(request);
        });
    };

    // A deployed, unchanged account: the list the runtime already has, else
    // a check. A new or changed one: a check straight away.
    const load = (): void => {
      const id = selectedAccount();
      // Another account's devices are not offered while this one's load.
      show([]);
      if (id === '') {
        requests.idle();
        return;
      }
      if (isUndeployed(id)) {
        checkAccount(id);
        return;
      }
      const request = requests.loading();
      $.getJSON(`alexa-smart-home-v3/devices/${encodeURIComponent(id)}`)
        .done((devices: unknown) => {
          if (!requests.isLatest(request)) return;
          show(devices);
          requests.setStatus(
            countText(Array.isArray(devices) ? devices.length : 0),
          );
          requests.done(request);
        })
        .fail(() => {
          if (requests.isLatest(request)) checkAccount(id);
        });
    };

    select.on('change', () => {
      $('#node-input-name').val(select.find('option:selected').text());
    });
    load();
    $('#node-input-conf').on('change', load);
    // A refresh keeps the device chosen in the dialog when the answer comes.
    const refresh = (): void => {
      const id = selectedAccount();
      if (id !== '') checkAccount(id, () => chosenDevice(select));
    };
    button.on('click', refresh);
    retry.on('click', refresh);
  }

  /**
   * Shows "Add-in version <version>" in the element with this ID, at the bottom of
   * an edit dialog. The version is the one Node-RED's node registry has for
   * the node's type, as the palette manager shows it. When the editor does
   * not have one, the line stays hidden.
   */
  function showVersion(type: string, elementId: string): void {
    const nodeSet = RED.nodes.registry?.getNodeSetForType?.(type);
    const version = nodeSet?.version;
    if (typeof version !== 'string' || version === '') return;
    const line = $(`#${elementId}`).text(`Add-in version ${version}`);
    // The package name and version on hover, as the palette manager names it.
    if (typeof nodeSet?.module === 'string' && nodeSet.module !== '') {
      line.attr('title', `${nodeSet.module} ${version}`);
    }
    line.show();
  }

  /** The name to save: the selected device's, else the saved one. */
  function saveDeviceName(node: DeviceNode): void {
    const selected = $('#node-input-device option:selected');
    if (selected.length > 0) {
      node.name = selected.text();
      $('#node-input-name').val(selected.text());
    }
  }

  window.alexaSmartHomeV3 = {
    prepareAccountCheck,
    prepareDevicePicker,
    saveDeviceName,
    showVersion,
  };
})();
