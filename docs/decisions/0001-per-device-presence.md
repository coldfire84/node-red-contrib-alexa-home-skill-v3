---
status: Accepted
date: 2026-12-22
decision-makers: project owner
---

# 0001. Per-device presence: the add-in reports which devices it serves

## Context and problem

The add-in keeps one retained presence message per MQTT client on `presence/<username>/<clientId>`: `{"status":"online","version":"…"}` while connected, cleared by a clean close or by the client's MQTT Last Will. With it the web service knows that an account has a Node-RED connected, but not which of the account's devices that Node-RED can act on. Devices are defined in the web service, and a user may define devices that no flow uses, or remove the command node for a device and keep the device. A command for such a device is published, nobody answers, and the voice assistant reports a failure only after the acknowledgement timeout.

Alexa and Google both expect a device that cannot be reached to say so: Alexa through the `Alexa.EndpointHealth` `connectivity` property (`UNREACHABLE`) and the `ENDPOINT_UNREACHABLE` error, Google through `deviceOffline` and `online: false` in QUERY. Account-level presence cannot tell one device from another.

How should the add-in tell the service which devices are live?

Scope: the add-in's presence message and the contract it follows. The web service's use of it (fail fast, reachability in state reports) is described here as the reason for the choice and is built in the web service.

## Decision drivers

- Correct per device, not per account, so that Alexa and Google can be told the truth about each device.
- Several Node-RED instances (clients) may use one account, each with its own devices.
- Add-ins already in use (0.4.x) send no presence at all, and 0.5 add-ins before this change send no list: they must work exactly as today.
- Deploys stop and start many nodes at once; that must not flood the broker.
- No stale state: a client that stops, crashes or loses its connection must not leave devices marked live.
- Small and simple: one message per client, as today, within the broker's limits.
- The service stays the place where devices and their capabilities are defined; the add-in only says which are live.

## Considered options

### (a) Account-level presence only (as today)

The presence message says that a client is online, and nothing about devices.

- Good: already built; nothing more to send.
- Good: a command for an account with no client online can fail at once.
- Bad: a command for a device no flow uses still waits for the timeout.
- Bad: the service cannot report a single device as unreachable to Alexa or Google.

### (b) The device list inside the retained presence message

The online message gains `devices`: the endpoint IDs of the deployed, enabled command nodes of that client, sorted and without repeats. The add-in publishes the whole list on every connect, and again after a deploy once the nodes have settled, only if the list changed.

- Good: one retained message per client, as today; the Last Will and the clean close clear the list with the presence, so no device stays live after its client is gone.
- Good: the whole list each time, so a repeated or lost message does no harm, and the newest message is always the full truth.
- Good: several clients per account combine simply: a device is live if any online client lists it.
- Good: an optional field; older add-ins, which send no list, keep today's behaviour.
- Bad: the message grows with the number of devices, so it needs limits; a client over them sends no list and is treated like an older add-in.
- Bad: a deploy that changes nodes costs one more message (after the debounce).

### (c) A separate retained topic per device

Each command node keeps its own retained message, for example `presence/<username>/<clientId>/<endpointId>`.

- Good: small messages; a change touches one device only.
- Bad: one Last Will per connection cannot clear many topics, so a client that vanishes leaves its devices marked live; a crash needs the service to clear them by matching client IDs.
- Bad: many retained messages per account, a deeper topic tree for the broker rules, and more messages on every deploy.
- Bad: two nodes for one device, or one device on two clients, need extra rules to decide who clears what.

### (d) The service polls the add-in

The service asks each client which devices it serves, for example on a request topic, and caches the answer.

- Good: no state kept on the broker.
- Bad: a new request and response in the protocol, with timeouts and retries; stale between polls.
- Bad: load grows with the number of accounts, whether anything changed or not; the add-in already knows when something changes.

## Decision outcome

Chosen option: **(b) the device list inside the retained presence message**, because it is correct per device and per client, keeps the clearing that presence already has (Last Will and clean close), stays one message per client, and leaves older add-ins unchanged. (a) cannot report a single device; (c) loses the Last Will's guarantee; (d) adds a new exchange to solve something the add-in can simply announce.

The rules:

- **Shape.** `{"status":"online","version":"<add-in version>","devices":["<endpointId>", …]}`, retained, QoS 1, on the client's presence topic. `devices` is optional.
- **What is listed.** The endpoint IDs of the command nodes of that account node (account) that Node-RED has started: disabled nodes and the nodes of disabled flows are not started, so they are not listed. Command nodes inside a subflow are listed, as each instance starts its own copy. Two nodes for one device list it once. State nodes do not count: they report state, they do not take commands. Each account node has its own list.
- **When.** On every connect (the broker may have lost retained messages), and after nodes start or stop once nothing has changed for 1.5 s, only if the list changed. A full deploy starts a new client, which publishes its own list; the old client's message is cleared.
- **Limits.** At most 1000 devices, endpoint IDs of 1 to 256 characters, and a payload of at most 16 KB. An ID outside the limits cannot be an endpoint ID and is not listed. A client whose list would not fit sends the message without `devices`.
- **Meaning for the service.** For an account where at least one online client sends a list, a device that no online client lists is not reachable: a command for it can be answered at once (Alexa `ENDPOINT_UNREACHABLE`, Google `deviceOffline`), and state reports can say `UNREACHABLE` / `online: false`. When no online client sends a list (older add-ins, or a list over the limits), the service behaves as it does today.
- **What it does not change.** Devices and their capabilities are still defined in the web service; the list only says which are live. The web service can also use it to show devices that no flow uses.

## Consequences

- Good: commands for devices that no running flow handles fail at once instead of after the timeout.
- Good: the service can report unreachable devices to Alexa and Google per device.
- Good: nothing changes for users of older add-ins, or for flows.
- Bad: the presence message is larger, and a deploy that changes command nodes sends one more message.
- Bad: during the 1.5 s after a deploy the list can be behind; a command in that window behaves as it does today for that device.
- Follow-up: the web service validates the list, tracks it per client, and answers or reports accordingly; telling Alexa proactively when a device's reachability changes (a `ChangeReport`) is a separate step.
- Follow-up: the broker's rules must allow each account to publish to `presence/<username>/#`; until then the broker drops presence messages and nothing changes.

## Confirmation

- The presence contract (schema and limits) is checked by its own tests, and the add-in's messages are checked against it.
- Add-in tests cover the list for disabled nodes and flows, two nodes for one device, several accounts, full and partial deploys, the debounce, reconnects, and the limits.
- Review of the web service's change against the rules above.

## More information

- Alexa `EndpointHealth`: <https://developer.amazon.com/en-US/docs/alexa/device-apis/alexa-endpointhealth.html>
- Alexa error responses (`ENDPOINT_UNREACHABLE`): <https://developer.amazon.com/en-US/docs/alexa/device-apis/alexa-errorresponse.html>
- Google Smart Home errors and exceptions (`deviceOffline`): <https://developers.home.google.com/cloud-to-cloud/intents/errors-exceptions>
- Prior art: Home Assistant's MQTT availability (per-entity availability topics with a Last Will): <https://www.home-assistant.io/integrations/mqtt/>
- MQTT 3.1.1, retained messages and the Will message: <https://docs.oasis-open.org/mqtt/mqtt/v3.1.1/os/mqtt-v3.1.1-os.html>
- Revisit if accounts need more devices than the limits allow, or if the service needs to know more than "live" per device.
