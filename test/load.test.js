"use strict";
// Loads alexa.js the way Node-RED does and checks it registers the four
// node types that saved flows refer to.
const assert = require("node:assert/strict");
const { test } = require("node:test");

test("registers the four node types", () => {
  const registered = [];
  const noop = () => {};
  const RED = {
    nodes: {
      registerType: (type) => registered.push(type),
      createNode: noop,
      getNode: noop,
    },
    httpAdmin: { get: noop, post: noop, use: noop },
    warn: noop,
  };
  require("../alexa.js")(RED);
  assert.deepEqual(registered.sort(), [
    "alexa-smart-home-v3",
    "alexa-smart-home-v3-conf",
    "alexa-smart-home-v3-resp",
    "alexa-smart-home-v3-state",
  ]);
});
