/**
 * What the editor's Devices sidebar is told about the known state: for each
 * device, the names of its properties, its values, when the flow last
 * reported it, how many values wait to be sent and whether all of them
 * came from the service. The values are the flow's when it reported any,
 * else the service's; only text, numbers and true or false (text is
 * already capped where it is kept). They reach only an editor user with
 * read on the account node, through the overview route. Pure.
 */
import type { DeviceStates, SampledValue } from './device-state.js';

/** One device's known state. */
export interface KeptSummary {
  /** The key the state is kept under (the canonical endpoint ID). */
  readonly endpointId: string;
  /** The property names, sorted. */
  readonly properties: readonly string[];
  /** The newest sample the flow reported; null when it reported none. */
  readonly lastReportAt: number | null;
  /** How many values are still to be sent. */
  readonly waiting: number;
  /** True when every value is the service's, from its device list. */
  readonly fromServiceOnly: boolean;
  /** The values shown: the flow's, else the service's. */
  readonly values: Readonly<Record<string, ShownValue>>;
}

/** A value as the sidebar shows it. */
type ShownValue = string | number | boolean;

const isShown = (value: unknown): value is ShownValue =>
  typeof value === 'string' ||
  typeof value === 'number' ||
  typeof value === 'boolean';

/** The values of the samples, of those `keep` keeps, that can be shown. */
const shownValues = (
  known: Readonly<Record<string, SampledValue>>,
  keep: (sample: SampledValue) => boolean,
): Record<string, ShownValue> =>
  Object.fromEntries(
    Object.entries(known).flatMap(([name, sample]) =>
      keep(sample) && isShown(sample.value) ? [[name, sample.value]] : [],
    ),
  );

/** Sorts strings the same way everywhere, whatever the locale. */
const byCodeUnit = (left: string, right: string): number =>
  left < right ? -1 : Number(left > right);

const isFromFlow = (sample: SampledValue): boolean => sample.source === 'flow';

/** The known state of every device kept, by endpoint ID. */
export function summariseStates(
  states: Pick<DeviceStates, 'knownDevices' | 'deviceState'>,
): KeptSummary[] {
  return [...states.knownDevices()].sort(byCodeUnit).flatMap((endpointId) => {
    const known = states.deviceState(endpointId);
    if (known === undefined) return [];
    const samples = Object.values(known);
    const reported = samples
      .filter(isFromFlow)
      .map(({ sampledAt }) => sampledAt);
    return [
      {
        endpointId,
        properties: Object.keys(known).sort(byCodeUnit),
        lastReportAt: reported.length === 0 ? null : Math.max(...reported),
        waiting: samples.filter(({ isUnsent }) => isUnsent).length,
        fromServiceOnly: reported.length === 0,
        values: shownValues(known, (sample) =>
          reported.length === 0 ? true : isFromFlow(sample),
        ),
      },
    ];
  });
}
