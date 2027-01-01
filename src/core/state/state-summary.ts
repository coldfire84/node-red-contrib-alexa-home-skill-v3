/**
 * What the editor's Devices sidebar is told about the known state: for each
 * device, the names of its properties, when the flow last reported it, how
 * many values wait to be sent and whether all of them came from the
 * service. Only names, times and counts leave here, never a value. Pure.
 */
import type { DeviceStates, SampledValue } from './device-state.js';

/** One device's known state, without its values. */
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
}

/** Sorts strings the same way everywhere, whatever the locale. */
const byCodeUnit = (left: string, right: string): number =>
  left < right ? -1 : Number(left > right);

const isFromFlow = (sample: SampledValue): boolean => sample.source === 'flow';

/** The known state of every device kept, by endpoint ID, without values. */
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
      },
    ];
  });
}
