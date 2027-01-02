/** The parts of the Node-RED editor's API the editor scripts use. */
declare const RED: {
  /** A text from the locale files (i18next). */
  _(key: string, options?: Readonly<Record<string, unknown>>): string;
  readonly nodes: {
    node(id: string): unknown;
    /** Calls back with each flow node the editor holds, saved or not. */
    eachNode(callback: (node: unknown) => unknown): void;
    /** Calls back with each configuration node. */
    eachConfig(callback: (node: unknown) => unknown): void;
    /** Missing or incomplete in some editors: every part is checked. */
    readonly registry?: {
      readonly getNodeSetForType?: (
        type: string,
      ) =>
        { readonly version?: unknown; readonly module?: unknown } | undefined;
    };
  };
  readonly sidebar: {
    addTab(options: {
      readonly id: string;
      readonly label: string;
      readonly name: string;
      readonly iconClass: string;
      readonly content: JQuery;
      readonly toolbar?: JQuery;
      readonly enableOnEdit?: boolean;
      /** Called when the tab is shown. */
      readonly onchange?: () => void;
    }): void;
    removeTab(id: string): void;
    show(id: string): void;
  };
  readonly actions: {
    add(name: string, handler: () => void): void;
    remove(name: string): void;
  };
  readonly popover: {
    /** A menu under a button: arrow keys move, Escape closes. */
    menu(options: {
      readonly options: readonly {
        readonly label: string;
        readonly onselect: () => void;
      }[];
      readonly onclose?: (isCancelled: boolean) => void;
    }): {
      show(options: {
        readonly target: JQuery;
        readonly align: string;
        readonly offset: readonly number[];
      }): void;
    };
  };
  readonly view: {
    /** Shows the node on the canvas, opening its flow. */
    reveal(id: string): void;
  };
  /** Messages from the runtime. */
  readonly comms: CommsPort;
  readonly events: {
    on(event: string, handler: () => void): void;
    off(event: string, handler: () => void): void;
  };
  /** Missing before login is set up; hasPermission reads the user's scope. */
  readonly user?: {
    readonly hasPermission?: (permission: string) => boolean;
  };
  readonly utils: {
    getNodeLabel(node: unknown, defaultLabel: string): string;
  };
  notify(
    /** A string is HTML; text from a node goes in a jQuery element. */
    message: string | JQuery,
    options: {
      readonly modal?: boolean;
      readonly fixed?: boolean;
      readonly type?: string;
      readonly timeout?: number;
      readonly buttons?: readonly {
        readonly text: string;
        readonly class?: string;
        readonly click: () => void;
      }[];
    },
  ): { close(): void };
};

/** The parts of RED.comms the editor uses; on and off are newer. */
interface CommsPort {
  subscribe(
    topic: string,
    callback: (topic: string, data: unknown) => void,
  ): void;
  unsubscribe(
    topic: string,
    callback: (topic: string, data: unknown) => void,
  ): void;
  on?(event: string, handler: () => void): void;
  off?(event: string, handler: () => void): void;
}

interface Window {
  /** The editor script's functions, called from alexa.html. */
  alexaSmartHomeV3: {
    prepareAccountCheck(nodeId: string): void;
    prepareDevicePicker(node: { device?: unknown; name?: unknown }): void;
    saveDeviceName(node: { device?: unknown; name?: unknown }): void;
    showVersion(type: string, elementId: string): void;
  };
  /**
   * The Devices sidebar, added and removed with the account node type
   * (alexa.html); `model` holds its pure parts, for the tests.
   */
  alexaSmartHomeV3Devices: {
    add(): void;
    remove(): void;
    readonly model: unknown;
  };
}
