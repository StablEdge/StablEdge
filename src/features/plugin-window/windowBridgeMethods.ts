import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import {
  closePluginWindow,
  focusPluginWindow,
  listPluginWindowDisplays,
  openPluginWindow,
  setPluginWindowPosition,
  setPluginWindowLayout,
  setPluginWindowTitle,
  startCurrentWindowDragging,
  type PluginWindowCapabilities,
  type PluginWindowOpenRequest,
} from "../../platform/pluginWindows";
import { MAX_PLUGIN_SURFACE_TITLE_CHARS } from "../plugin-workspace/bridgeConstants";
import { bridgeError, requiredString } from "../plugin-workspace/bridgeMessaging";
import {
  PLUGIN_SURFACE_KIND,
  registerPluginSurfaceMethodHandler,
  type PluginSurfaceContext,
  type PluginSurfaceRequest,
  type PluginSurfaceRequestHandler,
} from "../plugin-workspace/surface";
import { closeWithFade } from "./windowFade";

const ACTIVATION_REQUIRED = PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED;
const WINDOW_PERMISSION_DENIED = PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_PERMISSION_DENIED;
const INVALID_REQUEST = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST;

/** 本 JS 环境里「自己这个窗口」的信息；只有壳页提供，主窗口 / 工作区窗口为空。 */
export interface PluginWindowSelf {
  capabilities: () => PluginWindowCapabilities | null;
  /** `window.set_title` 成功后回传宿主拼好的完整标题（app 外壳标题栏用）。 */
  onTitle?: (title: string) => void;
}

function isWindowSurface(context: PluginSurfaceContext): boolean {
  return context.surfaceKind === PLUGIN_SURFACE_KIND.WINDOW;
}

/** 非窗口 surface 代插件转发时带上发起面板的 instance，宿主据此核对它属于该插件。 */
function forwardedInstance(context: PluginSurfaceContext): { instance_id?: string } {
  return isWindowSurface(context) ? {} : { instance_id: context.instanceId };
}

function requireActivation(params: Record<string, unknown>): void {
  if (params.user_activated !== true) {
    throw bridgeError(ACTIVATION_REQUIRED, "this window method requires user activation");
  }
}

function requireWindowSurface(context: PluginSurfaceContext, method: string): void {
  if (!isWindowSurface(context)) {
    throw bridgeError(WINDOW_PERMISSION_DENIED, `${method} is only available inside a window`);
  }
}

/** 整数坐标；宿主按 i32 / u32 反序列化，非整数在前端先拒绝，错误更清楚。 */
function requiredInteger(value: unknown, field: string, min?: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || (min !== undefined && value < min)) {
    throw bridgeError(INVALID_REQUEST, `${field} must be an integer`);
  }
  return value;
}

function optionalHandle(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  return requiredString(value, "window_handle");
}

/**
 * SDK 的 `capabilities().layouts` 是布局 id 列表；宿主给的是完整布局，这里收窄成 id，
 * 并保留 `position`（是否可调 `window.set_position`）。
 */
export function publicWindowCapabilities(capabilities: PluginWindowCapabilities) {
  return { ...capabilities, layouts: capabilities.layouts.map((layout) => layout.id) };
}

export function createWindowBridgeMethodHandlers(
  self: PluginWindowSelf | null,
): ReadonlyMap<string, PluginSurfaceRequestHandler> {
  const open = async ({ envelope, context }: PluginSurfaceRequest) => {
    requireActivation(envelope.params);
    const request: PluginWindowOpenRequest = {
      plugin_id: context.pluginId,
      window_id: requiredString(envelope.params.window_id, "window_id"),
      user_activated: true,
      ...forwardedInstance(context),
    };
    const result = await openPluginWindow(request);
    return { window_handle: result.window_handle };
  };

  const close = async ({ envelope, context }: PluginSurfaceRequest) => {
    const handle = optionalHandle(envelope.params.window_handle);
    if (handle === undefined && !isWindowSurface(context)) {
      throw bridgeError(INVALID_REQUEST, "window_handle is required outside a window");
    }
    if (handle === undefined) {
      // 窗口关自己：先淡出。关别的窗口由对方宿主直接销毁。
      await closeWithFade(() => closePluginWindow({}));
      return null;
    }
    await closePluginWindow({ window_handle: handle, ...forwardedInstance(context) });
    return null;
  };

  const focus = async ({ envelope, context }: PluginSurfaceRequest) => {
    requireActivation(envelope.params);
    await focusPluginWindow({
      window_handle: requiredString(envelope.params.window_handle, "window_handle"),
      user_activated: true,
      ...forwardedInstance(context),
    });
    return null;
  };

  const setTitle = async ({ envelope, context }: PluginSurfaceRequest) => {
    requireWindowSurface(context, envelope.method);
    const tail = requiredString(envelope.params.title, "title");
    if (tail.length === 0 || tail.length > MAX_PLUGIN_SURFACE_TITLE_CHARS) {
      throw bridgeError(INVALID_REQUEST, "title length is out of range");
    }
    // 先调命令再回调：可选链短路会连同 await 一起跳过。
    const title = await setPluginWindowTitle(tail);
    self?.onTitle?.(title);
    return null;
  };

  const setLayout = async ({ envelope, context }: PluginSurfaceRequest) => {
    requireWindowSurface(context, envelope.method);
    return setPluginWindowLayout(requiredString(envelope.params.layout_id, "layout_id"));
  };

  const startDrag = async ({ envelope, context }: PluginSurfaceRequest) => {
    requireWindowSurface(context, envelope.method);
    await startCurrentWindowDragging();
    return null;
  };

  const capabilities = async ({ envelope, context }: PluginSurfaceRequest) => {
    requireWindowSurface(context, envelope.method);
    const current = self?.capabilities() ?? null;
    if (!current) throw bridgeError(WINDOW_PERMISSION_DENIED, "window is not ready");
    return publicWindowCapabilities(current);
  };

  /** 快速拒绝未授权；宿主每次仍实时核对 `ui.window.position`（撤销后立即生效）。 */
  const requirePosition = (context: PluginSurfaceContext, method: string) => {
    requireWindowSurface(context, method);
    if (!self?.capabilities()?.position) {
      throw bridgeError(WINDOW_PERMISSION_DENIED, "ui.window.position is not granted");
    }
  };

  const setPosition = async ({ envelope, context }: PluginSurfaceRequest) => {
    requirePosition(context, envelope.method);
    await setPluginWindowPosition({
      x: requiredInteger(envelope.params.x, "x"),
      y: requiredInteger(envelope.params.y, "y"),
      display: requiredInteger(envelope.params.display, "display", 0),
      user_activated: envelope.params.user_activated === true,
    });
    return null;
  };

  const displays = async ({ envelope, context }: PluginSurfaceRequest) => {
    requirePosition(context, envelope.method);
    return listPluginWindowDisplays();
  };

  return new Map<string, PluginSurfaceRequestHandler>([
    [PLUGIN_WORKSPACE_METHOD.WINDOW_OPEN, open],
    [PLUGIN_WORKSPACE_METHOD.WINDOW_CLOSE, close],
    [PLUGIN_WORKSPACE_METHOD.WINDOW_FOCUS, focus],
    [PLUGIN_WORKSPACE_METHOD.WINDOW_SET_TITLE, setTitle],
    [PLUGIN_WORKSPACE_METHOD.WINDOW_SET_LAYOUT, setLayout],
    [PLUGIN_WORKSPACE_METHOD.WINDOW_START_DRAG, startDrag],
    [PLUGIN_WORKSPACE_METHOD.WINDOW_CAPABILITIES, capabilities],
    [PLUGIN_WORKSPACE_METHOD.WINDOW_SET_POSITION, setPosition],
    [PLUGIN_WORKSPACE_METHOD.WINDOW_DISPLAYS, displays],
  ]);
}

/** 在 surface router 上注册全部 `window.*` 方法，返回一次性注销函数。 */
export function installWindowBridgeMethods(self: PluginWindowSelf | null): () => void {
  const disposers = [...createWindowBridgeMethodHandlers(self)].map(([method, handler]) =>
    registerPluginSurfaceMethodHandler(method, handler),
  );
  return () => {
    for (const dispose of disposers) dispose();
  };
}
