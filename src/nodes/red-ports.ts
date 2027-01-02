/**
 * Types for the parts of the Node-RED runtime API the add-in uses. A local
 * shim rather than @types/node-red, which would pull Express and the whole
 * runtime's types into the build. Only the Node-RED shells (src/nodes) and
 * the tests import it; the core and the protocols never see Node-RED.
 */

/** A message on a Node-RED wire. */
export type NodeMessage = Record<string, unknown>;

/** The status shown under a node in the editor; `{}` clears it. */
interface NodeStatus {
  readonly fill?: 'red' | 'green' | 'yellow' | 'blue' | 'grey';
  readonly shape?: 'ring' | 'dot';
  readonly text?: string;
}

/** A Node-RED context store (node, flow or global). */
interface ContextStore {
  get(key: string, store?: string): unknown;
  set(key: string, value: unknown, store?: string): void;
}

type InputListener = (
  message: NodeMessage,
  send: (message: NodeMessage | readonly (NodeMessage | null)[]) => void,
  done: (error?: Error) => void,
) => void;

/** `done` must be called once the node has finished closing. */
type CloseListener = (removed: boolean, done: () => void) => void;

/** A node instance, after `RED.nodes.createNode`. */
export interface Node {
  readonly id: string;
  readonly type: string;
  name?: string;
  credentials: Readonly<Record<string, string | undefined>>;
  on(event: 'input', listener: InputListener): void;
  on(event: 'close', listener: CloseListener): void;
  send(message: NodeMessage | readonly (NodeMessage | null)[]): void;
  status(status: NodeStatus): void;
  log(message: unknown): void;
  warn(message: unknown): void;
  error(message: unknown, sourceMessage?: NodeMessage): void;
  debug(message: unknown): void;
  trace(message: unknown): void;
  context(): ContextStore & {
    readonly flow: ContextStore;
    readonly global: ContextStore;
  };
}

/** A node's saved configuration, as it is in the flow file. */
interface NodeDefinition {
  readonly id: string;
  readonly type: string;
  readonly name?: string;
  readonly [property: string]: unknown;
}

type NodeConstructor = (this: Node, definition: NodeDefinition) => void;

interface CredentialDefinition {
  readonly type: 'text' | 'password';
}

/** The parts of Express the admin routes use. */
interface AdminRequest {
  readonly params: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}
interface AdminResponse {
  status(code: number): AdminResponse;
  send(body?: unknown): void;
  sendStatus(code: number): void;
  /** Sets a response header. */
  set(field: string, value: string): AdminResponse;
  /** 'finish' once the response is sent; 'close' when the connection ends. */
  once(event: 'finish' | 'close', listener: () => void): unknown;
}
type AdminHandler = (
  request: AdminRequest,
  response: AdminResponse,
  next: () => void,
) => void;

/** The runtime API Node-RED passes to the module's register function. */
export interface NodeAPI {
  /** The running Node-RED's version (missing in some test harnesses). */
  readonly version?: () => string;
  /** Node-RED's settings; userDir is where it keeps flows (missing in tests). */
  readonly settings?: { readonly userDir?: string };
  readonly nodes: {
    createNode(node: Node, definition: NodeDefinition): void;
    getNode(id: string): Node | null;
    registerType(
      type: string,
      constructor: NodeConstructor,
      options?: {
        readonly credentials?: Readonly<Record<string, CredentialDefinition>>;
      },
    ): void;
  };
  readonly log: {
    info(message: unknown): void;
    warn(message: unknown): void;
    error(message: unknown): void;
    debug(message: unknown): void;
    trace(message: unknown): void;
  };
  readonly httpAdmin: {
    get(path: string, ...handlers: AdminHandler[]): void;
    post(path: string, ...handlers: AdminHandler[]): void;
    use(path: string, ...handlers: AdminHandler[]): void;
  };
  readonly auth: {
    needsPermission(permission: string): AdminHandler;
  };
  /**
   * Messages to the open editors (missing in some test harnesses). Node-RED
   * sends each one to every editor signed in with status.read.
   */
  readonly comms?: {
    publish(topic: string, data: unknown, retain: boolean): void;
  };
}
