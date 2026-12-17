/**
 * 示例卡「查看」浮层的宿主命令（0.4.6）。前端只交 `pluginId + cardId + source`，
 * 要加载哪个 workspace、带什么 ref 由宿主从当前卡片自己查，页面和前端都指定不了。
 */
import type { PluginStarterCardSource, PluginStarterViewSession } from "../generated/commands";
import { CMD } from "./commands";
import { invokeCmd } from "./invoke";

export interface PluginStarterViewTarget {
  pluginId: string;
  cardId: string;
  source: PluginStarterCardSource;
}

/** 签发浮层会话；卡已不在、插件停用、没声明 view 时宿主返回对应错误码。 */
export function openPluginStarterView(
  target: PluginStarterViewTarget,
): Promise<PluginStarterViewSession> {
  return invokeCmd(CMD.PLUGIN_STARTER_VIEW_OPEN, {
    request: { pluginId: target.pluginId, cardId: target.cardId, source: target.source },
  });
}

/** 关浮层时回收会话；失败只影响宿主那条会话记录，由调用方记日志。 */
export function closePluginStarterView(instanceId: string): Promise<void> {
  return invokeCmd(CMD.PLUGIN_STARTER_VIEW_CLOSE, { request: { instanceId } });
}
