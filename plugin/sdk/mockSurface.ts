import type {
  PluginJsonValue,
  PluginSurfaceApi,
  PluginSurfaceKind,
  PluginSurfaceMessage,
  PluginSurfaceMessageSender,
  PluginSurfaceMessageTarget,
  PluginSurfacePostMessageOptions,
} from "./workspace";

/** 与宿主一致的上限（`plugin::window::messaging`）。 */
export const MOCK_SURFACE_MESSAGE_MAX_BYTES = 64 * 1024;
export const MOCK_SURFACE_MESSAGES_PER_WINDOW = 60;
export const MOCK_SURFACE_RATE_WINDOW_MS = 1_000;
export const MOCK_SURFACE_MESSAGE_EVENT = "surface.message";

const TARGETS: ReadonlySet<string> = new Set([
  "all",
  "workspace",
  "window",
  "page",
  "topbar",
  "editor",
]);

export interface MockSurfaceOptions {
  /** 本 mock 页面扮演的位置；缺省为侧栏面板。决定宿主填写的 `from`。 */
  surfaceKind?: PluginSurfaceKind;
  /** 扮演插件窗口时的句柄。 */
  surfaceWindowHandle?: string;
  /** 每条通过校验的消息都会回调（相当于宿主转发出去）；不会回送给本页面自己。 */
  onSurfacePost?: (
    target: PluginSurfaceMessageTarget,
    data: PluginJsonValue,
    from: PluginSurfaceMessageSender,
    options: PluginSurfacePostMessageOptions,
  ) => Promise<void> | void;
  now?: () => number;
}

type Emit = (name: string, payload: unknown) => Promise<unknown>;
type On = (name: string, listener: (payload: unknown) => void) => () => void;

function mockError(code: string, message: string, retryable = false) {
  return Object.assign(new Error(message), { code, retryable });
}

function isJson(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object") return false;
  if (Array.isArray(value)) return value.every(isJson);
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  return Object.values(value).every(isJson);
}

/**
 * 浏览器 mock 的 `surface` API：按宿主规则校验（目标、JSON、64 KiB、60 条/秒、句柄只配 window），
 * 不回送给自己。模拟收到别的 surface 的消息用 {@link emitMockSurfaceMessage}。
 */
export function createMockSurfaceApi(
  options: MockSurfaceOptions,
  _emit: Emit,
  on: On,
): { surface: PluginSurfaceApi } {
  const now = options.now ?? Date.now;
  const sent: number[] = [];
  const from: PluginSurfaceMessageSender = {
    surface_kind: options.surfaceKind ?? "workspace",
    ...(options.surfaceWindowHandle ? { window_handle: options.surfaceWindowHandle } : {}),
  };
  const surface: PluginSurfaceApi = {
    postMessage: async (target, data, postOptions = {}) => {
      if (!TARGETS.has(target)) throw mockError("PLUGIN_SURFACE_MESSAGE_INVALID", "target is invalid");
      if (postOptions.window_handle !== undefined && target !== "window") {
        throw mockError("PLUGIN_SURFACE_MESSAGE_INVALID", "window_handle requires target window");
      }
      if (!isJson(data)) {
        throw mockError("PLUGIN_SURFACE_MESSAGE_INVALID", "data must be JSON-serializable");
      }
      const bytes = new TextEncoder().encode(JSON.stringify(data)).byteLength;
      if (bytes > MOCK_SURFACE_MESSAGE_MAX_BYTES) {
        throw mockError("PLUGIN_SURFACE_MESSAGE_TOO_LARGE", "message is too large");
      }
      const current = now();
      while (sent.length > 0 && current - sent[0] >= MOCK_SURFACE_RATE_WINDOW_MS) sent.shift();
      if (sent.length >= MOCK_SURFACE_MESSAGES_PER_WINDOW) {
        throw mockError("PLUGIN_SURFACE_MESSAGE_RATE_LIMITED", "too many messages", true);
      }
      sent.push(current);
      await options.onSurfacePost?.(
        target,
        structuredClone(data),
        { ...from },
        { ...postOptions },
      );
      return {};
    },
    onMessage: (listener) =>
      on(MOCK_SURFACE_MESSAGE_EVENT, (payload) => listener(payload as PluginSurfaceMessage)),
  };
  return { surface };
}

/** 模拟同插件另一个 surface 发来一条消息（测试与本地预览用）。 */
export function emitMockSurfaceMessage(
  api: { events: { emit(name: string, payload?: unknown): Promise<null> } },
  message: PluginSurfaceMessage,
): Promise<null> {
  return api.events.emit(MOCK_SURFACE_MESSAGE_EVENT, structuredClone(message));
}
