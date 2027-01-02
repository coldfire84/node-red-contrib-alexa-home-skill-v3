/*
 * A device's state in a few words, in its own units: "On · 80 %",
 * "21.5 °C · Heat to 20 °C", "Locked". Pure: the values come from the
 * overview (the flow's, else the service's, then marked so).
 */

const DEGREES_PER_TURN = 360;
/** Each hue name covers this many degrees, centred on its hue. */
const HUE_SECTOR = 30;
/** The hue names, one per sector from red at 0 degrees. */
const HUES = [
  'red',
  'orange',
  'yellow',
  'green',
  'green',
  'green',
  'cyan',
  'blue',
  'blue',
  'purple',
  'purple',
  'pink',
] as const;

/** Below this saturation a colour reads as white. */
const WHITE_BELOW = 0.1;

/** Numbers are shown with at most one decimal. */
const TENTHS = 10;

const UNITS: Readonly<Record<string, string>> = {
  CELSIUS: '°C',
  FAHRENHEIT: '°F',
};

type Values = Readonly<Record<string, string | number | boolean>>;

/** A value as text: a number with at most one decimal. */
const numberText = (value: unknown): string | undefined =>
  typeof value === 'number' && Number.isFinite(value)
    ? String(Math.round(value * TENTHS) / TENTHS)
    : undefined;

/** A word for a value the locale knows, else the value as written. */
const wordOf = (group: string, value: unknown): string | undefined =>
  typeof value === 'string' && value !== ''
    ? tr(`value.${group}.${value}`, { defaultValue: value })
    : undefined;

/** "21.5 °C", in the device's scale. */
function degrees(value: unknown, scale: string | null): string | undefined {
  const text = numberText(value);
  if (text === undefined) return undefined;
  const unit = (scale === null ? undefined : UNITS[scale]) ?? '°';
  return `${text} ${unit}`;
}

/** A hue name, or white for a pale colour. */
function hueName(values: Values): string | undefined {
  const { colorHue: hue, colorSaturation: saturation } = values;
  if (typeof hue !== 'number') return undefined;
  if (typeof saturation === 'number' && saturation < WHITE_BELOW) {
    return tr('value.hue.white');
  }
  const turned = hue + HUE_SECTOR / 2;
  const sector = Math.floor(
    (((turned % DEGREES_PER_TURN) + DEGREES_PER_TURN) % DEGREES_PER_TURN) /
      HUE_SECTOR,
  );
  return tr(`value.hue.${HUES[sector] ?? 'red'}`);
}

/** The thermostat: "Heat to 20 °C", "Heat" or "Set to 20 °C". */
function thermostat(values: Values, scale: string | null): string | undefined {
  const mode = wordOf('mode', values.thermostatMode);
  const target = degrees(values.thermostatSetPoint, scale);
  if (target === undefined) return mode;
  return mode === undefined
    ? tr('value.setTo', { target })
    : tr('value.modeTo', { mode, target });
}

/** What a number reads as, with its words. */
const counted = (key: string, value: unknown): string | undefined => {
  const text = numberText(value);
  return text === undefined ? undefined : tr(key, { value: text });
};

/** Each part of the state, in the order read. */
function parts(values: Values, scale: string | null): (string | undefined)[] {
  return [
    wordOf('power', values.power),
    wordOf('lock', values.lock),
    wordOf('contact', values.contact),
    wordOf('motion', values.motion),
    counted('value.percent', values.brightness ?? values.percentage),
    hueName(values),
    counted('value.kelvin', values.colorTemperature),
    degrees(values.temperature, scale),
    thermostat(values, scale),
    counted('value.humidity', values.humidity),
    values.mute === true || values.mute === 'ON'
      ? tr('value.muted')
      : undefined,
    counted('value.volume', values.volume),
    wordOf('playback', values.playback),
    typeof values.input === 'string' && values.input !== ''
      ? values.input
      : undefined,
    counted('value.level', values.rangeValue),
    typeof values.mode === 'string' && values.mode !== ''
      ? values.mode
      : undefined,
  ];
}

/**
 * The row's state line: undefined when nothing is known. The service's
 * values, when the flows reported none, say so.
 */
function stateText(row: Row): string | undefined {
  const { kept } = row;
  if (kept === undefined) return undefined;
  const words = parts(kept.values, row.device.temperatureScale).filter(
    (part): part is string => part !== undefined,
  );
  if (words.length === 0) return undefined;
  if (kept.fromServiceOnly) words.push(tr('value.fromService'));
  return words.join(' · ');
}
