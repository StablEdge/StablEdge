import type { BridgeEnvelope } from "../bridgeValidation";
import type { PluginSurfaceHostKind } from "./pluginSurfaceConstants";

export type { PluginSurfaceHostKind };
/** 一个存活 surface 的身份；同一插件可同时有多个实例，`instanceId` 是唯一键。 */
export interface PluginSurfaceContext {
  pluginId: string;
  /** 该 surface 加载的 workspace（顶栏为 item id）。 */
  workspaceId: string;
  instanceId: string;
  surfaceKind: PluginSurfaceHostKind;
  /** 打开方给的初始上下文（窗口 handle、编辑器文件等）；`bridge.ready` 以 `initial_context` 下发。 */
  initialContext?: Record<string, unknown>;
}

/** 已通过来源 / 协议版本 / instance / nonce / 去重 / 限流校验的一次 bridge 请求。 */
export interface PluginSurfaceRequest {
  envelope: BridgeEnvelope;
  context: PluginSurfaceContext;
}

/** 位置专属的 bridge 方法处理器（侧栏面板、顶栏、窗口壳页……各自实现）。 */
export type PluginSurfaceRequestHandler = (request: PluginSurfaceRequest) => Promise<unknown>;

/**
 * `window.*` 与 `profile.set_status` 的统一入口（方案 §5）。默认实现一律拒绝；
 * 分支 C（插件窗口）/ D（信息条）注入真实实现。
 */
export type PluginSurfaceMethodRouter = (request: PluginSurfaceRequest) => Promise<unknown>;

/** 宿主暴露给调用方的命令式句柄：向本 surface 推送宿主事件。 */
export interface PluginSurfaceHandle {
  postEvent: (event: string, payload: unknown) => void;
}

/** 插件包内词条快照（`host.locale_changed` 载荷）。 */
export interface PluginSurfaceLocaleBundle {
  locale: string;
  messages: Record<string, string>;
}
