# node-red-contrib-alexa-smart-home

Node-RED nodes for controlling your devices with Alexa and Google Assistant.

You set up your devices on the hosted service at [red.cb-net.co.uk](https://red.cb-net.co.uk) and link the Alexa skill or the Google Home action to your account. When you say "Alexa, turn on the kitchen light", the service sends the command to your Node-RED and a command node passes it into your flow. A state node sends the light's state back, so the Alexa and Google Home apps show whether it is on.

The service is free to use.

## New in 0.6.1

- **A Smart home sidebar.** For each account it shows whether the bridge is connected and the service available, the devices in use on this bridge and the rest under **Not on this bridge**, the nodes that use each device, and when its state was last reported. **Problems** lists only what needs a fix. **Details** counts commands and times answers since Node-RED started. **Send now** sends the last known state again; **Clear**, under **More**, forgets it until your flows report again.
- **"device not found"** shows on a node whose device is no longer on the account.
- **Google "brighter", "dimmer", "warmer" and "cooler"** reach your flow as `AdjustBrightness` and `AdjustTargetTemperature`, for devices that do not report state, once the service sends them.

## New in 0.6

- **Humidity.** Send `humidity` to the state node for temperature sensors and thermostats.
- **Relative commands work straight after a deploy.** The state node keeps each device's last state across deploys, and after Node-RED starts it picks up the last state the service holds, so "brighter" or "raise the blind" is reported.
- **Google thermostat setpoints come in the thermostat's own scale,** with `msg.temperatureScale` to match.
- **Google is told a command was accepted** when the command node answers it by itself, and the state your flow reports follows.

## New in 0.5.1

- **One state node for many devices.** Tick **Device from message** and the state node reports the device named in `msg.endpointId`.
- **`msg.assistant`** on each command says whether it came from `"alexa"` or `"google"`.
- **"Open the blind a bit more"** from Google reaches your flow as `AdjustRangeValue`, and the state node keeps the position within the device's range.

## New in 0.5

- **Check account.** The account dialog can test your username and password before you deploy.
- **Device lists load straight away** when you choose an account, sorted by name.
- **State updates go out at once,** instead of after a fixed one-second delay.
- **The state node checks each message** and tells you what to fix, for example `brightness must be a whole number from 0 to 100; got 500`.
- **More Google commands reach your flow:** mute, channels, inputs, cancelling a scene and start over.
- **Faster failures when Node-RED is offline.** The nodes tell the service which devices they handle, so the service can answer at once instead of making Alexa or Google wait for a reply that cannot come.
- **TLS only.** The nodes always connect with TLS and check the server's certificate.

If you are upgrading from 0.4, read [Upgrading from 0.4](#upgrading-from-04) first. The [changelog](CHANGELOG.md) lists every change.

## Requirements

- Node-RED 4.1 or later. Node-RED 5 is recommended.
- Node.js 22.9 or later, or Node.js 24 or later.

On older versions, stay on 0.4.x until you upgrade Node-RED and Node.js.

## Install

In Node-RED, open **Manage palette**, choose **Install**, search for `node-red-contrib-alexa-smart-home` and install it.

Or run this in your Node-RED user directory (`~/.node-red` by default), then restart Node-RED:

```sh
npm install node-red-contrib-alexa-smart-home
```

## Set up

1. [Create an account](https://red.cb-net.co.uk/help/start/account) on the service.
2. [Add your first device](https://red.cb-net.co.uk/help/start/first-device).
3. Link [Alexa](https://red.cb-net.co.uk/help/start/connect-alexa) or [Google Home](https://red.cb-net.co.uk/help/start/connect-google).
4. In Node-RED, add an **alexa-smart-home-v3** node to a flow. Open it, add an account with your username and password, click **Check account**, then deploy.
5. Build your flow. The help has [recipes](https://red.cb-net.co.uk/help/recipes) for lights, plugs, thermostats, blinds, locks and sensors.

## Nodes

- **alexa-smart-home-v3** (command): sends a message into your flow for each command for its device. `msg.command` is the command, `msg.payload` its value and `msg.assistant` the assistant that sent it, `"alexa"` or `"google"`.
- **alexa-smart-home-v3-state** (state): sends a device's state to the service. Give it `msg.payload.state`, or wire it to a command node's output. With **Device from message** ticked, it reports the device named in `msg.endpointId` (or `msg._endpointId` from a command node), so one node can report many devices. It keeps each device's last state in memory across deploys, and writes nothing to disk.
- **alexa-smart-home-v3-resp** (response): tells Alexa or Google whether a command worked. Use it when a command node has **Auto Acknowledge** turned off, and answer within 1 second.

Each node's help in the editor lists every property.

## Smart home sidebar

The **Smart home** sidebar shows what is happening on your bridge: whether it is connected, which devices it serves and what needs fixing. Open it from the sidebar's list of tabs, where it is called **Smart home**.

<img src="docs/images/sidebar.png" alt="The Smart home sidebar: the connection summary, then each device on this bridge with its mark, state and the age of its last report" width="300">

- **Green**: your flows reported the device since Node-RED started. The line below shows its state, such as "On · 80 %".
- **Grey**: your flows have not reported it since Node-RED started. The line below shows the last state the service holds, marked "from the service".
- **Amber**: a problem, with its reason below, such as "No command node".

Devices with a node on this bridge come first. The rest of the account's devices are under **Not on this bridge**. Click a device to show its node on the canvas; a device with a command node and a state node has a link to each. **Problems** lists only what needs a fix, and nodes whose device is not on the account.

<img src="docs/images/sidebar-problems.png" alt="The Problems filter: a node whose device is not on the account, and a device with no command node" width="300">

**Send now** sends the last state your flows reported for each device again. **Clear**, under the **More actions** button, forgets it until your flows report again. **Details** shows the connection, reconnects, the device list, commands and answer times.

<img src="docs/images/sidebar-details.png" alt="Details: connected since, reconnects, the device list, commands, answer time and updates waiting" width="300">

Everything in the sidebar is read from this Node-RED. The bridge counts the figures itself, in Node-RED's memory: they start again when Node-RED restarts and are not sent to the service. Only the device list and the service's last known state come from the service. The sidebar updates when something changes, without asking Node-RED on a timer.

## Account settings

- **Username** and **Password**: your login for the service.
- **MQTT Hostname** and **Web API Hostname**: the service's servers. Leave them as they are.

## Upgrading from 0.4

Install 0.5 and restart Node-RED. Your flows, settings and credentials stay as they are. Before you upgrade, check:

- **Versions.** You need Node-RED 4.1 or later and Node.js 22.9 or later.
- **Port 8883.** The nodes now connect with TLS on port 8883 only. 0.4 fell back to unencrypted MQTT on port 1883; 0.5 never does. Make sure a firewall or proxy lets Node-RED reach port 8883.
- **Two Google commands.** Cancelling a scene now sends `Deactivate` with `OFF`, and "start over" sends `StartOver`. Check any flow that tests `msg.command` for these.
- **Copies of a user directory.** Each Node-RED user directory has its own install ID, kept in `.alexa-smart-home-installs.json`. Two copies started from the same directory, such as a restored backup or a cloned container, share the ID and keep taking the connection from each other. See _Troubleshooting_.

## Troubleshooting

- **"refused: not authorized" or "bad user name or password"**: open the account, click **Check account**, fix the username or password, and deploy.
- **"username or password not set" or "MQTT host not set"**: open the account and fill in the missing setting.
- **No connection after upgrading**: check that Node-RED can reach port 8883, and that its clock is right. A wrong clock makes the certificate check fail.
- **"taken over"**: another Node-RED with the same install ID is using the account, usually a copy of this user directory. Stop the copy you do not want. To run both, stop the copy, delete `.alexa-smart-home-installs.json` in its user directory and start it again. Both will then receive every command.
- **Alexa says a device is not responding** while **Auto Acknowledge** is off: the response node must answer within 1 second. It logs a warning when an answer is late.
- **The app shows the wrong state**: look for a warning from the state node. It names each property it did not send and why.
- **A node shows "device not found"**: the device was deleted or renamed on the service, or belongs to another account. Open the node and choose another device, or delete the node. The Smart home sidebar counts these nodes above its list, with **Show node** to find them.
- **Alexa or Google shows an old state**: open the Smart home sidebar and press **Send now**. It sends the last state your flows reported for each device. It can be pressed again 30 s after it starts sending.

For more detail, set Node-RED's log level to `debug`. The [troubleshooting help](https://red.cb-net.co.uk/help/troubleshoot) covers problems on the service side.

## Device types

Lights (on and off, brightness, colour, white temperature), plugs and switches, thermostats, locks, blinds and fans, scenes, contact, motion, temperature and humidity sensors, and media devices (volume, channels, inputs, playback). Alexa and Google do not support every type the same way. [Device types](https://red.cb-net.co.uk/help/devices/types) shows what each one supports.

## Security

The Smart home sidebar shows device names, their last known state, times and counts. Its counts are kept in Node-RED's memory only, start again when Node-RED restarts and are never sent anywhere. Reading it needs read permission on the account node: anyone with it can see the state of every device on the account. Node-RED tells open editors only that an account changed, with no names or values, and the sidebar then reads the details with that permission; **Send now** and **Clear** need write permission. Without `adminAuth` in Node-RED's settings, anyone who can reach the editor can use them, as they can deploy, so set up [adminAuth](https://nodered.org/docs/user-guide/runtime/securing-node-red) if others can reach it.

To report a security problem, see [SECURITY.md](SECURITY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

An answer on `response/` may carry an optional `reason`: `"unsupported"` when the add-in could not read the command. Services that do not know the field ignore it.

## Licence

[Apache 2.0](LICENSE).
