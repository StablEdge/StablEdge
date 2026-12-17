import { useTranslation } from "react-i18next";
import { Server } from "../../../shared/ui/icons";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { ABILITY_CATALOG_GRID_CLASS } from "../../skills/AbilityCatalogPrimitives";
import {
  ABILITY_LOADED_HEADING_ICON_SIZE,
  AbilityLoadedHeading,
} from "../../skills/AbilityLoadedHeading";
import { mcpLoadedServers } from "./mcpAvailability";
import { McpServerCard } from "./McpServerCard";
import { McpServerDialogs } from "./McpServerDialogs";
import { useMcpCardActions } from "./useMcpCardActions";
import { useMcpServers } from "./useMcpServers";
import { useMcpWarmUp } from "./useMcpWarmUp";

/**
 * 「已装载 › 全部」里的 MCP 区块：和 MCP 页签同一张完整卡片（开关 + ⋯），点卡片原地打开详情，
 * 开关 / 菜单 / 确认卡 / 预热与 `McpSection` 一致。列出全部已配置的服务器（`mcpLoadedServers`，
 * 方案 B），停用 / 待信任的靠状态角标区分。一台都没配时整块不渲染，但弹窗照挂：
 * 删掉最后一台时正在进行的弹窗不能跟着消失。
 */
export function McpLoadedSection() {
  const { t } = useTranslation("skills");
  const { servers, reload, catalogTick } = useMcpServers();
  const { warmingIds, warmUp } = useMcpWarmUp(servers);
  const actions = useMcpCardActions(reload, warmUp);
  const listed = mcpLoadedServers(servers);

  return (
    <>
      {listed.length > 0 && (
        <section className="space-y-4" data-testid="mcp-loaded-section">
          <AbilityLoadedHeading
            icon={<Server size={ABILITY_LOADED_HEADING_ICON_SIZE} />}
            label={t("ability.tab.mcp")}
          />
          {actions.actionError && (
            <InlineAlert tone="danger" role="alert">
              {actions.actionError}
            </InlineAlert>
          )}
          <div className={ABILITY_CATALOG_GRID_CLASS}>
            {listed.map((server) => (
              <McpServerCard
                key={server.id}
                server={server}
                busy={actions.busyId === server.id}
                warming={warmingIds.has(server.id)}
                onOpen={() => actions.openDetail(server.id)}
                onToggle={(next) => void actions.toggle(server.id, next)}
                onMenu={(action) => actions.runMenu(server, action)}
              />
            ))}
          </div>
        </section>
      )}
      <McpServerDialogs
        actions={actions}
        catalogTick={catalogTick}
        reload={reload}
        warmUp={warmUp}
      />
    </>
  );
}
