/**
 * 主窗口这一端的中继处理器登记表（Q459）。
 *
 * 窗口发来的请求在主窗口里交给这里登记的处理器：`agent.lite.*` / `agent.trigger` 由 bridge 线登记
 * （与界面无关的那一层处理函数），`account.*` 由账号线登记。处理器只用 {@link PluginWindowRelayContext}
 * 里宿主给的身份与授权，不查前端的界面登记（窗口实例不在主窗口的 surface 登记表里）。
 *
 * 没登记处理器的方法回 `PLUGIN_AGENT_LITE_UNAVAILABLE`（可重试），与主窗口未就绪同一处理。
 */
import type { PluginOriginSurface } from "../../../entities/chat/pluginOrigin";

/** 窗口发起的一次中继在主窗口里的上下文；全部字段由宿主按调用方 label 与会话填写。 */
export interface PluginWindowRelayContext {
  pluginId: string;
  workspaceId: string;
  /** 发起窗口的 surface 实例：这一轮的来源实例，事件按它回推。 */
  instanceId: string;
  /** 宿主按窗口会话核出的中继权限（契约第 24 条）。 */
  granted: readonly string[];
  /** 壳页按浏览器激活状态核实、宿主转来的用户手势。 */
  userActivated: boolean;
  surfaceKind: PluginOriginSurface;
}

/** 返回值原样（JSON）回给窗口里的插件；抛出带 `code` / `retryable` / `details` 的错误即失败。 */
export type PluginWindowRelayHandler = (
  method: string,
  params: Record<string, unknown>,
  context: PluginWindowRelayContext,
) => Promise<unknown>;

const handlers = new Map<string, PluginWindowRelayHandler>();

/** 给一组方法登记同一个处理器；返回注销函数（只注销自己登记的那几项）。 */
export function registerPluginWindowRelayHandler(
  methods: Iterable<string>,
  handler: PluginWindowRelayHandler,
): () => void {
  const owned = [...methods];
  for (const method of owned) handlers.set(method, handler);
  return () => {
    for (const method of owned) {
      if (handlers.get(method) === handler) handlers.delete(method);
    }
  };
}

export function pluginWindowRelayHandler(method: string): PluginWindowRelayHandler | undefined {
  return handlers.get(method);
}
