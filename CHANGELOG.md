# Changelog

## 0.6.1

Google's relative brightness and temperature commands need a later service update to be sent. The rest works with the service's 0.64 update.

### Added

- **A Smart home sidebar in the editor.** For each account:
  - A summary says whether the bridge is connected, and for how long, whether the service is available, and how many commands came in since Node-RED started. **Details** adds reconnects, the device list's age, answer times (median and slowest of the last 50 answered commands), commands with no answer in time and updates waiting to be sent.
  - Devices in use on this bridge are listed by name, one line each, with the age of their last report and their state below, such as "On · 80 %" or "20.5 °C · Heat to 21 °C". A green mark means your flows reported the device since Node-RED started; grey means they have not, and the state shown is the service's, marked "from the service"; amber is a problem, with its reason in place of the state. Clicking a device shows its node on the canvas; a device with a command node and a state node has a link to each. The rest of the account's devices are under **Not on this bridge**, closed by default.
  - Nodes whose device is not on the account are counted above the list, with **Show node** to find them. A failed connection or device list read is shown there too.
  - **Problems** lists only devices and nodes that need a fix.
  - The counts are kept in memory only, for each account, across deploys; they start again when Node-RED restarts and go when the account node is removed. The sidebar reads nothing on a timer: while it is open, Node-RED tells it when the account's status or device list changed, at most once every 2 s and without any figures, and it then reads them through the routes that need the account's read permission. It also reads on opening, on Refresh and after the editor reconnects. A command not answered in time is counted when its wait ends.
  - Reading it needs read permission on the account node, and shows the state of every device on the account. It works with the keyboard and screen readers.
- **Send now** in the sidebar sends the last state your flows reported for each device on the account, kept across deploys too, for when Alexa or Google shows an old state. It can be pressed again 30 s after it starts sending. Values picked up from the service are never sent.
- **Clear**, under **More** in the sidebar, forgets the account's kept state. Until your flows report again, relative commands start from the state the service holds, once the next device list loads. Send now and Clear need write permission on the account node.
- A command or state node whose device is not on the account's device list shows **device not found**, also when the list is empty. Connection problems still show first.
- Google's "brighter", "dimmer", "warmer" and "cooler" for devices that do not report state reach your flow: `BrightnessRelative` as `AdjustBrightness` and `TemperatureRelative` as `AdjustTargetTemperature`, with `msg.temperatureScale`. A payload the node cannot read is answered as not supported.

### Changed

- When the add-in answers a command as not supported, because it cannot read it, the answer says so with `reason: "unsupported"`. Services that do not know the field ignore it, so Alexa and Google answer as before.

## 0.6.0

Some of these changes need the service's 0.64 update, as noted. With an earlier service the add-in works as 0.5.1 did for those.

### Added

- **Humidity.** The state node sends `humidity`, a number from 0 to 100, for temperature sensors and thermostats. Tick Humidity on the device on the service website so Alexa and Google are told about it. `relativeHumidity`, `humidityAmbientPercent` and `thermostatHumidityAmbient` get a hint to use `humidity`.
- **The state node keeps each device's last state across deploys.** "Brighter", "raise the blind" and other relative commands are reported straight after a full deploy or a change to the account node. Before, the state was lost and the next relative command was not reported until the flow sent the device's state again. The state is kept in Node-RED's memory; nothing is written to disk. After a deploy, only values that had not been sent yet are sent again.
- **After Node-RED starts, the state node picks up the last state the service holds** for each device, once the account's device list has loaded, a few seconds after the start. It is only the starting point for relative commands: it is never sent back on its own, and the flow's next report replaces it. Needs the service's 0.64 update.

### Changed

- The command node's automatic acknowledgement tells the service it was automatic, so Google is told the command was accepted, and the state your flow reports follows. Answers from the response node are unchanged. Needs the service's 0.64 update.
- A device you save on the service website reaches Node-RED at once: the account's device list is fetched as soon as the service announces the change. Before, the fetch waited up to 10 s, and at least 30 s after the previous one. The random wait of up to 30 s after a start stays, so many bridges starting together do not all ask at once.
- The account's kept state starts empty when you change its MQTT host, Web API host or username, or delete or disable the account node. Changing only the password keeps it.
- Each time the device list loads, the state node forgets devices that have left the account and properties a device no longer has an interface for. When a thermostat or temperature sensor changes between Celsius and Fahrenheit, its kept setpoint and temperature are dropped.

### Fixed

- Google thermostat setpoints reach your flow in the thermostat's own scale, with `msg.temperatureScale` set to match. Before, they were always labelled `CELSIUS`. Needs the service's 0.64 update. **Fahrenheit thermostats used with Google need this version** for a correct label. If your flow converted Google's setpoints from Celsius itself, remove that conversion.

## 0.5.1

### Added

- **Device from message** on the state node reports the device that each message names in `msg.endpointId`, or in `msg._endpointId` from a command node, so one state node can report many devices. The device must be on the account's device list. If it is not, or the list has not loaded, the state is not sent and the node warns once. The setting is off by default, and state nodes made with earlier versions keep reporting their configured device.
- Command node messages have `msg.assistant`, `"alexa"` or `"google"`, so a flow can tell which assistant sent the command without looking for `msg.extraInfo` or `msg.params`.
- "Open the blind a bit more" and "close it 10% more" from Google reach your flow. Google's `OpenCloseRelative` comes as `AdjustRangeValue` with the change in `msg.payload`, for example `5` or `-10`, the same as Alexa's "raise the blind". The state node adds the change to the last `rangeValue` it reported. Before, the command was answered as not supported.

### Fixed

- After a relative range command, such as Alexa's "raise the blind" or Google's "open the blind a bit more", the state node keeps the new `rangeValue` within the device's range: 0 to 100 for a blind, 0 to 10 for a fan's speed. Before, a blind could be reported at 110 or -5. While the device list has not loaded, or gives the device no valid range, the change is added as before, with no limit.
- "Turn the heating on" from Google no longer makes the state node warn that `"ON"` is not a valid `thermostatMode`. Google sends `on` to restore the previous mode. The command node still passes it on as `SetThermostatMode` with `"ON"`. The state node sends no state for it and warns once that the flow should send the mode the device is in. A flow that sends `thermostatMode: "ON"` itself is told the same.

## 0.5.0

The nodes are rewritten in TypeScript. Node types, settings and credentials are the same, so flows made with 0.4 keep working after the upgrade.

### Before you upgrade

- **Node-RED 4.1 or later and Node.js 22.9 or later are required.** Node-RED 5 is recommended. On older versions, stay on 0.4.x.
- **TLS only, on port 8883.** 0.4 tried TLS and then fell back to unencrypted MQTT on port 1883. 0.5 never uses port 1883, checks the server's certificate and host name, and ignores the transport setting saved by earlier versions. Node-RED must be able to reach port 8883.
- **Cancelling a Google scene sends `Deactivate` with `"OFF"`.** Before, it activated the scene.
- **"Start over" from Google sends `StartOver`.**
- **One install ID for each user directory.** It is kept in `.alexa-smart-home-installs.json`. Two Node-RED instances started from copies of the same user directory share the ID and take the connection from each other; the nodes then show "taken over". Stop the copy you do not want, or delete that file in the copy's user directory before starting it.

### Added

- **Check account** in the account dialog tests the username and password before you deploy, and shows how many devices the account has or why sign-in failed. When the editor has a login, only signed-in users can use it. The password is never logged, and checks are rate-limited for each account.
- The edit dialog of each node shows the add-in's version at the bottom, for example `Add-in version 0.5.0`, with the package name and version on hover.
- Command and state nodes list the account's devices as soon as you choose the account, sorted by name, with a Retry button if the list cannot load.
- While Node-RED is connected, the nodes tell the service which devices have a deployed command node, so the service can answer at once when Node-RED is offline instead of after a wait.
- Each response includes `handledMs`, the time the flow took to answer, so a slow flow can be told apart from a slow connection.
- The state node works out the new value after a relative command, such as "dim the light by 20%", from the last state it reported.
- The state node checks `msg.payload.state` before sending and warns with what to fix, for example `brightness must be a whole number from 0 to 100; got 500`. It also warns once about a property that has no effect.
- The response node warns when a manual answer comes more than 1 second after the command.
- More Google commands reach your flow: `SetMute`, `ChangeChannel`, `SkipChannels`, `SelectInput`, `Deactivate` and `StartOver`.

### Changed

- State is sent only for devices on your account.
- State updates are sent at once instead of after a fixed one-second delay. Updates within the next half second are merged.
- After a lost connection the nodes reconnect after 5 seconds, then wait longer after each failure, up to 60 seconds. A refused connection shows the reason, for example "refused: not authorized".
- When it fetches the device list, the add-in sends its own version, the Node-RED version and the Node.js major version. It sends no host names, file paths or other details of your system.
- Per-message detail is logged at debug level. An error in one node no longer stops the others.
- A command this version does not support is answered as failed at once, with a warning that names it.
- The device list is fetched with a 10-second limit. If the fetch fails, the previous list is kept.
- The help for each node is rewritten.

### Fixed

- Google volume up and down now include the number of steps.
- The state node reports a Google fan speed as a range value, thermostat mode `HEATCOOL` as `AUTO`, and passes on `mode`.
- For a Google command to several devices, the response node answers for the right device.
- Devices whose IDs are not numbers can be chosen in the editor.
- Saving an account no longer sends the stored-password placeholder as the password.
- Saving a node while its device list cannot load no longer clears its name.
- An account with no username, password or MQTT host no longer tries to connect, and its nodes say what is missing.
- Malformed MQTT messages are ignored with a warning.
- Stopping or redeploying a flow closes each account's connection cleanly.
- The add-in no longer changes Node.js's TLS settings for the whole process.

### Removed

- The MQTT security setting. The nodes always use TLS.
- The Context Store setting. The nodes keep the last state of each device in memory.
- The **Send state only for listed devices** setting.
- The dependencies `body-parser`, `uuid` and `semver`.
