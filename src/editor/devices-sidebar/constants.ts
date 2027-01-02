/*
 * The Devices sidebar ("Smart home"), in parts: scripts/build.mjs joins
 * them, in the order of SIDEBAR_PARTS, inside one function, into
 * resources/devices-sidebar.js. Nothing but window.alexaSmartHomeV3Devices
 * reaches the editor's globals. This part: the names and numbers the other
 * parts share.
 */

const SIDEBAR_ID = 'alexa-smart-home-v3-devices';
const ACTION_SHOW = 'alexa-smart-home-v3:show-devices';
/** The wait before a failed read is tried again, doubled each time. */
const FIRST_RETRY_MS = 5000;
/** The longest wait between reads while they keep failing. */
const MAX_RETRY_MS = 300_000;
const STYLE_ID = 'alexa-smart-home-v3-devices-style';
/** Marks the elements that keep focus when the panel is drawn again. */
const KEY = 'data-ashv3-key';
/** Node-RED's small button. */
const SMALL_BUTTON = 'red-ui-button red-ui-button-small';
/** A list of rows. */
const LIST_CLASS = 'ashv3-devices-list';

const ACCOUNT_TYPE = 'alexa-smart-home-v3-conf';
const COMMAND_TYPE = 'alexa-smart-home-v3';
const STATE_TYPE = 'alexa-smart-home-v3-state';
const TEXT = 'node-red-contrib-alexa-smart-home/alexa:devices.';
const ROUTES = 'alexa-smart-home-v3/';
/** An account's change signal: CHANGED_TOPIC in nodes/config-node.ts. */
const CHANGED_TOPIC = 'alexa-smart-home/changed';
/** What Send now and Clear ask for: WRITE_PERMISSION in nodes/admin-routes.ts. */
const WRITE_PERMISSION = 'alexa-smart-home-v3-conf.write';

const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_TOO_MANY = 429;

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const MS_PER_MINUTE = MS_PER_SECOND * SECONDS_PER_MINUTE;
const MS_PER_DAY = MS_PER_MINUTE * MINUTES_PER_HOUR * HOURS_PER_DAY;
