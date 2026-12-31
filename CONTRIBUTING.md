# Contributing

Thank you for helping. This guide covers setting up, the checks a change must pass, and how the code is laid out.

## Setting up

The project pins its tools with [mise](https://mise.jdx.dev): Node.js, gitleaks and lefthook.

```sh
mise install
mise run setup   # npm ci, then installs the git hooks
```

Without mise, use Node.js 24, run `npm ci`, and install gitleaks and lefthook yourself.

Dependencies come from the npm registry only, and `package-lock.json` is committed. Use `npm ci` rather than `npm install` unless you are changing dependencies.

## Making a change

1. Branch from `main`.
2. Make the change, with tests.
3. Run `npm run check` (see below).
4. Commit with a [Conventional Commits](https://www.conventionalcommits.org) message, such as `fix: keep the device name when the list cannot load`. Say why the change is needed, not only what it does. commitlint checks the message.
5. Open a pull request against `main`.

The git hooks run gitleaks, Prettier and ESLint on commit, commitlint on the message, and the type check and tests before a push. CI runs the same checks and more on every pull request.

## Checks

`npm run check` runs the checks CI runs on every pull request:

| Script                      | What it checks                                                                |
| --------------------------- | ----------------------------------------------------------------------------- |
| `npm run format:check`      | Prettier formatting                                                           |
| `npm run lint`              | ESLint, with typescript-eslint's strict type-checked rules                    |
| `npm run typecheck`         | strict TypeScript for the sources, the tests, the build and the editor script |
| `npm run test:coverage`     | the tests, with coverage thresholds                                           |
| `npm run check:deps`        | the layer rules below (dependency-cruiser)                                    |
| `npm run check:dead-code`   | unused files, exports and dependencies (knip)                                 |
| `npm run check:duplication` | copied code (jscpd)                                                           |
| `npm run check:pack`        | the files in the package, and its size                                        |
| `npm run check:package`     | the package.json fields (publint)                                             |
| `npm run check:licenses`    | the licences of the runtime dependencies                                      |

CI also runs these. You can run them locally:

- `npm run test:smoke`: packs the add-in, installs it in a new Node-RED 5 and checks that the nodes, editor and admin routes load. Pass Node-RED versions to test others, for example `npm run test:smoke -- 5 4` (CI runs both: the latest 5.x and the latest 4.x).
- `npm run test:upgrade`: installs 0.4.68 from npm in a new Node-RED, deploys a flow with an account, upgrades it to this version and checks that the flow, settings and credentials still work. It runs its own TLS MQTT broker.
- `npm run test:integration` with a Mosquitto broker:

  ```sh
  node scripts/mosquitto.mjs start      # needs Docker or Podman; prints both values below
  MOSQUITTO_URL=mqtts://127.0.0.1:18883 \
    MOSQUITTO_CA=/tmp/alexa-smart-home-mosquitto-tls/ca.pem npm run test:integration
  node scripts/mosquitto.mjs stop
  ```

- `npm run test:mutation`: Stryker mutation testing of `src/core` and `src/protocol`. The run fails below a score of 95. CI runs it weekly. Add tests to raise the score; do not lower the threshold.

## Layout

The add-in is written in TypeScript in `src/`. `npm run build` compiles it to `dist/`, which Node-RED loads, and compiles the editor script to `resources/`.

The code is in layers. Each may use only the layers listed for it, and `npm run check:deps` enforces this:

| Layer     | Folder           | What it does                                                                                        | May use           |
| --------- | ---------------- | --------------------------------------------------------------------------------------------------- | ----------------- |
| core      | `src/core/`      | the add-in's behaviour: sessions, state, commands, the device list. No I/O, no MQTT, no Node-RED.   | nothing else      |
| protocol  | `src/protocol/`  | reads and writes the service's messages and topics. No I/O.                                         | core types        |
| transport | `src/transport/` | the MQTT and HTTP clients, adapted to the core's ports. The only code that uses the `mqtt` library. | core              |
| nodes     | `src/nodes/`     | the Node-RED nodes and editor routes. They reach MQTT and HTTP only through the core's ports.       | core              |
| editor    | `src/editor/`    | the script the Node-RED editor loads, compiled on its own for the browser.                          | nothing in `src/` |

`src/alexa.ts` is the entry point. It is the one place that connects the layers: it builds the transport and protocol adapters and passes them to the nodes.

`alexa.html` holds the node dialogs and help, and loads the editor script.

## Tests

- `test/unit/` tests each layer on its own, with a fake clock where time matters.
- `test/*.test.ts` tests the built nodes in a real Node-RED runtime with a fake MQTT client (`test/harness.ts`).
- `test/contract/` describes the messages the service accepts. `test/fixtures/golden/` records what the add-in sends, so a change to it shows in the diff.
- `test/integration/` connects to real MQTT brokers.

Tests must give the same result every run: use the fake clock instead of real waits, and a fixed seed for property tests.

## Releases

Maintainers release from a version tag. The release workflow builds and tests the package, then publishes it to npm with provenance through trusted publishing; no npm token is stored in the repository.
