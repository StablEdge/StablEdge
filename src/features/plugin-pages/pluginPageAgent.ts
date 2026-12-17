/**
 * 整页里的 Agent 接口（Q459 接口契约 §1、§10 第 10 条）：只放开 `agent.lite.*` 与 `agent.trigger`。
 *
 * - 「当前对话」＝主窗口当前活动对话（整页没有对话锚点），不迁草稿、不带工作区绑定；
 * - 不支持截图附件：不给截图钩子，请求带了 `capture_*` 由统一入口拒绝；
 * - 其余 `agent.*`（上下文、事件、截图）在整页照旧不可用，下发的授权清单里也不出现。
 */
import { PLUGIN_ORIGIN_SURFACE } from "../../entities/chat/pluginOrigin";
import type { PluginWorkspaceSession } from "../../generated/commands";
import {
  AGENT_CAPABILITY_PREFIX,
  AGENT_SEND_CAPABILITIES,
  type AgentBridgeSurface,
} from "../plugin-workspace/agentLite";
import type { AvailablePluginWorkspace } from "../plugin-workspace/pluginWorkspaceCatalog";
import { usePluginSurfaceCatalogStore } from "./pluginSurfaceCatalogStore";

/** 下发给整页的授权清单：`agent.*` 里只留整页放开的两项，其余原样。 */
export function pluginPageGrantedPermissions(capabilities: readonly string[]): string[] {
  return capabilities.filter(
    (permission) =>
      !permission.startsWith(AGENT_CAPABILITY_PREFIX) || AGENT_SEND_CAPABILITIES.has(permission),
  );
}

/** 整页实例对应的 Agent 入口参数。 */
export function pluginPageAgentSurface(
  session: PluginWorkspaceSession,
  definition: AvailablePluginWorkspace,
): AgentBridgeSurface {
  return {
    origin: {
      pluginId: session.plugin_id,
      instanceId: session.instance_id,
      surfaceKind: PLUGIN_ORIGIN_SURFACE.PAGE,
    },
    capabilities: definition.capabilities,
  };
}

/**
 * 整页实例当前的授权：按插件 id 和 workspace id 到整页目录里取。插件被停用、卸载或这一页
 * 已不可用时目录里没有它，返回 null（`agent.lite.run` 事件据此不再投递）。
 */
export function pluginPageCapabilities(
  pluginId: string,
  workspaceId: string,
): readonly string[] | null {
  const page = usePluginSurfaceCatalogStore
    .getState()
    .catalog.pages.find(
      (entry) =>
        entry.workspace.pluginId === pluginId && entry.workspace.workspace.id === workspaceId,
    );
  return page ? page.workspace.capabilities : null;
}
