import type {
  PluginProfileApi,
  PluginWindowApi,
  PluginWindowCapabilities,
  PluginWindowDisplay,
  PluginWindowEventMap,
  PluginWindowHandle,
  PluginWindowPosition,
  PluginWindowSize,
} from "./workspace";

const MOCK_HANDLE_PREFIX = "mock-window-";
const MOCK_PLATFORM = "browser-mock";
const MOCK_LAYOUT_SIZE: PluginWindowSize = { width: 480, height: 360 };
const MOCK_DISPLAYS: readonly PluginWindowDisplay[] = [
  { index: 0, width: 1920, height: 1040, primary: true },
];

export interface MockWindowOptions {
  /** 覆盖默认能力（app 外壳、敏感能力全部关闭）。 */
  windowCapabilities?: Partial<PluginWindowCapabilities>;
  onWindowOpen?: (windowId: string) => Promise<void> | void;
  onWindowTitle?: (title: string) => Promise<void> | void;
  onWindowLayout?: (
    layoutId: string,
  ) => Promise<PluginWindowSize | void> | PluginWindowSize | void;
  onProfileStatus?: (itemId: string, text: string) => Promise<void> | void;
  /** 覆盖默认的单显示器列表。 */
  windowDisplays?: PluginWindowDisplay[];
  onWindowPosition?: (position: PluginWindowPosition) => Promise<void> | void;
}

type Emit = (name: string, payload: unknown) => Promise<unknown>;
type On = (name: string, listener: (payload: unknown) => void) => () => void;

/** 浏览器 mock 只模拟句柄与事件，不做真实窗口；宿主行为以 Rust 实现为准。 */
export function createMockWindowApi(
  options: MockWindowOptions,
  emit: Emit,
  on: On,
): { window: PluginWindowApi; profile: PluginProfileApi } {
  const handles = new Map<PluginWindowHandle, string>();
  let sequence = 0;
  const known = (handle: PluginWindowHandle) => {
    const windowId = handles.get(handle);
    if (!windowId) throw new Error(`Unknown mock window: ${handle}`);
    return windowId;
  };
  const capabilities = (): PluginWindowCapabilities => ({
    platform: MOCK_PLATFORM,
    chrome: "app",
    transparent: false,
    always_on_top: false,
    taskbar: true,
    rounded_corners: true,
    layouts: [],
    position: false,
    ...options.windowCapabilities,
  });
  const displayList = () => options.windowDisplays ?? MOCK_DISPLAYS.map((item) => ({ ...item }));
  /** 与宿主一致：未授予 `ui.window.position` 时拒绝。 */
  const requirePosition = () => {
    if (!capabilities().position) throw new Error("ui.window.position is not granted");
  };
  const window: PluginWindowApi = {
    open: async (windowId) => {
      await options.onWindowOpen?.(windowId);
      const existing = [...handles].find(([, id]) => id === windowId)?.[0];
      if (existing) return { window_handle: existing };
      const handle = `${MOCK_HANDLE_PREFIX}${++sequence}`;
      handles.set(handle, windowId);
      await emit("window.opened", { window_id: windowId, window_handle: handle });
      return { window_handle: handle };
    },
    close: async (handle) => {
      if (handle === undefined) return null;
      const windowId = known(handle);
      handles.delete(handle);
      await emit("window.closed", { window_id: windowId, window_handle: handle, reason: "plugin" });
      return null;
    },
    focus: async (handle) => {
      known(handle);
      await emit("window.focus_changed", { window_handle: handle, focused: true });
      return null;
    },
    setTitle: async (title) => {
      await options.onWindowTitle?.(title);
      return null;
    },
    setLayout: async (layoutId) => ({
      size: (await options.onWindowLayout?.(layoutId)) ?? { ...MOCK_LAYOUT_SIZE },
    }),
    startDragging: async () => null,
    capabilities: async () => capabilities(),
    setPosition: async (position) => {
      requirePosition();
      if (!displayList().some((display) => display.index === position.display)) {
        throw new Error(`Unknown mock display: ${position.display}`);
      }
      await options.onWindowPosition?.(position);
      return null;
    },
    displays: async () => {
      requirePosition();
      return displayList();
    },
    on: <K extends keyof PluginWindowEventMap>(
      name: K,
      listener: (payload: PluginWindowEventMap[K]) => void,
    ) => on(`window.${name}`, (payload) => listener(payload as PluginWindowEventMap[K])),
  };
  const profile: PluginProfileApi = {
    setStatus: async (itemId, text) => {
      await options.onProfileStatus?.(itemId, text);
      return null;
    },
  };
  return { window, profile };
}
