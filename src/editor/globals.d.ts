/** The parts of the Node-RED editor's API the editor script uses. */
declare const RED: {
  readonly nodes: { node(id: string): unknown };
};

interface Window {
  /** The editor script's functions, called from alexa.html. */
  alexaSmartHomeV3: {
    prepareAccountCheck(nodeId: string): void;
    prepareDevicePicker(node: { device?: unknown; name?: unknown }): void;
    saveDeviceName(node: { device?: unknown; name?: unknown }): void;
  };
}
