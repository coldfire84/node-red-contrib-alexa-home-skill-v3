/*
 * The list, pure: which nodes use which device, the nodes whose device is
 * missing, each device's mark and reason, and the rows by name, on this
 * bridge and the rest. Every string comes from locales/en-US/alexa.json.
 */

const tr = (key: string, options?: Readonly<Record<string, unknown>>) =>
  RED._(TEXT + key, options);
const say = ({ key, options }: Phrase): string => tr(key, options);

/** A field as text: a string or a number as written, anything else as ''. */
function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  return typeof value === 'number' ? String(value) : '';
}

const ALL_DIGITS = /^\d+$/u;
const LEADING_ZEROS = /^0+(?=\d)/u;

/** The same text for every spelling of one device: 7, "7" and "007". */
function canonicalId(value: unknown): string {
  const id = asText(value);
  return ALL_DIGITS.test(id) ? id.replace(LEADING_ZEROS, '') : id;
}

/** Adds a node to the list kept for its device. */
function addTo(
  map: Map<string, NodeRef[]>,
  device: string,
  node: NodeRef,
): void {
  map.set(device, [...(map.get(device) ?? []), node]);
}

/** Which nodes of the account use which device. */
function usageOf(nodes: readonly EditorNode[], accountId: string): Usage {
  const commands = new Map<string, NodeRef[]>();
  const states = new Map<string, NodeRef[]>();
  let hasMessageDevice = false;
  for (const node of nodes) {
    const isState = node.type === STATE_TYPE;
    if (node.conf !== accountId) continue;
    if (node.type !== COMMAND_TYPE && !isState) continue;
    if (isState && node.deviceFromMessage === true) {
      hasMessageDevice = true;
      continue;
    }
    const device = canonicalId(node.device);
    const ref = { id: node.id, name: asText(node.name) || device };
    addTo(isState ? states : commands, device, ref);
  }
  return { commands, states, hasMessageDevice };
}

const byName = (left: NodeRef, right: NodeRef): number =>
  left.name.localeCompare(right.name, undefined, {
    numeric: true,
    sensitivity: 'base',
  });

/**
 * The nodes whose device is not on the account: the runtime checks them
 * against the whole list (the rows may be capped), as the canvas does.
 */
function missingNodes(usage: Usage, missing: readonly string[]): NodeRef[] {
  const ids = new Set(missing);
  return [...usage.commands.values(), ...usage.states.values()]
    .flat()
    .filter(({ id }) => ids.has(id))
    .sort(byName);
}

/** Whether a flow has reported the device (not the service's values). */
const isReported = (kept: Kept | undefined): boolean =>
  kept !== undefined && !kept.fromServiceOnly && kept.lastReportAt !== null;

/** The mark and the reason of a device, from what can be acted on. */
function markOf(
  usage: Usage,
  device: Pick<Row, 'id' | 'device'>,
  kept: Kept | undefined,
): Pick<Row, 'mark' | 'reason'> {
  const { id } = device;
  // A device that only reports, such as a sensor, needs no command node.
  const hasCommands = device.device.takesCommands;
  if (hasCommands && usage.states.has(id) && !usage.commands.has(id)) {
    return { mark: 'warn', reason: { key: 'reason.noCommandNode' } };
  }
  if (kept?.fromServiceOnly === true) {
    return { mark: 'none', reason: { key: 'reason.fromService' } };
  }
  if (!isReported(kept)) {
    return { mark: 'none', reason: { key: 'reason.noReport' } };
  }
  const waiting = kept?.waiting ?? 0;
  return waiting > 0
    ? {
        mark: 'none',
        reason: { key: 'reason.waiting', options: { count: waiting } },
      }
    : { mark: 'ok', reason: undefined };
}

/** A device as a row. */
function rowOf(
  device: ListedDevice,
  usage: Usage,
  kept: Kept | undefined,
): Row {
  const id = canonicalId(device.endpointId);
  const isOnBridge =
    usage.commands.has(id) || usage.states.has(id) || isReported(kept);
  return {
    device,
    id,
    kept,
    isOnBridge,
    ...markOf(usage, { id, device }, kept),
  };
}

const byDeviceName = (left: Row, right: Row): number =>
  byName(
    { id: left.id, name: left.device.name },
    { id: right.id, name: right.device.name },
  );

/** The rows of an overview, by name: on this bridge, and the rest. */
function rowsOf(overview: Overview, usage: Usage) {
  const kept = new Map(
    overview.kept.map((entry) => [canonicalId(entry.endpointId), entry]),
  );
  const rows = overview.devices
    .map((device) =>
      rowOf(device, usage, kept.get(canonicalId(device.endpointId))),
    )
    .sort(byDeviceName);
  return {
    onBridge: rows.filter(({ isOnBridge }) => isOnBridge),
    elsewhere: rows.filter(({ isOnBridge }) => !isOnBridge),
  };
}

/** The words for the properties kept, each once, in order. */
const propertyWords = (properties: readonly string[]): string =>
  [
    ...new Set(
      properties.map((name) => tr(`property.${name}`, { defaultValue: name })),
    ),
  ].join(', ');

/** A type as people read it: LIGHT is "Light". */
function typeWord(type: string): string {
  const lower = type.toLowerCase().replace(/_/gu, ' ');
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}
