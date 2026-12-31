/**
 * The layers of the add-in and the direction dependencies may go
 * (CONTRIBUTING.md, "Architecture"):
 *
 *   core       devices, state, commands, the session; defines the ports
 *   protocol   the MQTT message formats and their checks; no I/O
 *   transport  the MQTT client and HTTP; the only code that does network I/O
 *   nodes      Node-RED wiring only
 *   alexa.ts   the entry point that puts them together
 *
 * core depends on nothing else; protocol and transport depend only on core;
 * nodes may use core but reach protocol and transport only through the
 * ports the entry point gives them.
 */
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'core-stays-pure',
      comment:
        'core holds the domain: no protocol, transport, Node-RED or MQTT code.',
      severity: 'error',
      from: { path: '^src/core/' },
      to: {
        path: ['^src/(protocol|transport|nodes)/', '^src/alexa\\.ts$'],
      },
    },
    {
      name: 'core-no-io',
      comment: 'core does no I/O: no network, file or process modules.',
      severity: 'error',
      from: { path: '^src/core/' },
      to: {
        dependencyTypes: ['core', 'npm'],
        pathNot: ['^node:crypto$', '^crypto$'],
      },
    },
    {
      name: 'protocol-no-io',
      comment: 'protocol is pure: only core types, no transport or Node-RED.',
      severity: 'error',
      from: { path: '^src/protocol/' },
      to: {
        pathNot: ['^src/(core|protocol)/'],
      },
    },
    {
      name: 'transport-only-core',
      comment: 'transport adapts MQTT and HTTP to the core ports.',
      severity: 'error',
      from: { path: '^src/transport/' },
      to: { path: ['^src/(protocol|nodes)/', '^src/alexa\\.ts$'] },
    },
    {
      name: 'nodes-through-ports',
      comment:
        'nodes reach protocol and transport only through ports given by alexa.ts.',
      severity: 'error',
      from: { path: '^src/nodes/' },
      to: {
        path: ['^src/(protocol|transport)/', '^mqtt$', '^src/alexa\\.ts$'],
      },
    },
    {
      name: 'mqtt-only-in-transport',
      comment: 'Only the transport talks to the MQTT client library.',
      severity: 'error',
      from: { pathNot: '^src/transport/' },
      to: { path: 'node_modules/mqtt/' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-orphans',
      severity: 'error',
      // The editor script runs in the browser on its own: nothing imports it.
      from: { orphan: true, path: '^src/', pathNot: '^src/editor/' },
      to: {},
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
  },
};
