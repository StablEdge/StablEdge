import type { PluginSurfaceContext, PluginSurfaceHandle } from "./pluginSurfaceTypes";

/**
 * 前端存活 surface 登记表，按 `instanceId` 索引。
 *
 * - `PluginSurfaceHost` 挂载时登记、卸载（或换 instance）时注销；注销后该 instance 的
 *   nonce 立即失效，迟到的 bridge 报文一律丢弃。
 * - 方案 §5 的宿主事件（`window.opened` 等）要「发给同插件的所有存活 surface」，
 *   由 {@link broadcastPluginSurfaceEvent} 按 pluginId 扇出。
 */
interface LiveSurface {
  context: PluginSurfaceContext;
  nonce: string;
  handle: PluginSurfaceHandle;
}

const live = new Map<string, LiveSurface>();

export function registerPluginSurface(
  context: PluginSurfaceContext,
  nonce: string,
  handle: PluginSurfaceHandle,
): () => void {
  const entry: LiveSurface = { context, nonce, handle };
  live.set(context.instanceId, entry);
  return () => {
    if (live.get(context.instanceId) === entry) live.delete(context.instanceId);
  };
}

/** instance 仍在、且 nonce 与登记一致时才算有效会话。 */
export function isPluginSurfaceLive(instanceId: string, nonce?: string): boolean {
  const entry = live.get(instanceId);
  if (!entry) return false;
  return nonce === undefined || entry.nonce === nonce;
}

export function listPluginSurfaces(pluginId?: string): PluginSurfaceContext[] {
  const contexts = [...live.values()].map((entry) => entry.context);
  return pluginId === undefined ? contexts : contexts.filter((ctx) => ctx.pluginId === pluginId);
}

/** 向单个存活 surface 推送一个宿主事件；实例不存在时返回 `false`（W4 按目标投递）。 */
export function postPluginSurfaceEvent(
  instanceId: string,
  event: string,
  payload: unknown,
): boolean {
  const entry = live.get(instanceId);
  if (!entry) return false;
  entry.handle.postEvent(event, payload);
  return true;
}

/** 向某插件的全部存活 surface 推送一个宿主事件；返回送达的实例数。 */
export function broadcastPluginSurfaceEvent(
  pluginId: string,
  event: string,
  payload: unknown,
): number {
  let delivered = 0;
  for (const entry of live.values()) {
    if (entry.context.pluginId !== pluginId) continue;
    entry.handle.postEvent(event, payload);
    delivered += 1;
  }
  return delivered;
}
