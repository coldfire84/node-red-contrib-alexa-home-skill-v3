/** The parts of the Node-RED editor's API the editor script uses. */
declare const RED: {
  readonly nodes: {
    node(id: string): unknown;
    /** Missing or incomplete in some editors: every part is checked. */
    readonly registry?: {
      readonly getNodeSetForType?: (
        type: string,
      ) =>
        { readonly version?: unknown; readonly module?: unknown } | undefined;
    };
  };
};

interface Window {
  /** The editor script's functions, called from alexa.html. */
  alexaSmartHomeV3: {
    prepareAccountCheck(nodeId: string): void;
    prepareDevicePicker(node: { device?: unknown; name?: unknown }): void;
    saveDeviceName(node: { device?: unknown; name?: unknown }): void;
    showVersion(type: string, elementId: string): void;
  };
}
