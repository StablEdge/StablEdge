import type { SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, Server } from "../../../shared/ui/icons";
import { SkillCatalogCard } from "../../../components/Skills/SkillCatalogCard";
import { CATALOG_CLAMP_TEXT_CLASS } from "../../../components/Skills/catalogCardStyles";
import type { McpServerSummary } from "../../../generated/commands";
import { MoreMenu, type MoreMenuItem } from "../../../shared/ui/MoreMenu";
import { StatusTag } from "../../../shared/ui/StatusTag";
import { Switch } from "../../../shared/ui/Switch";
import { ToneTag } from "../../../shared/ui/ToneTag";
import {
  MCP_CARD_MENU,
  MCP_CARD_WRAPPER_CLASS,
  MCP_ICON_SIZE,
  STATUS_TONE,
  STATUS_UNTRUSTED,
} from "./constants";
import { TEST_ID_CARD_TOOLS_CONNECTING } from "./constantsList";
import { mcpCodedErrorText } from "./mcpApi";
import { mcpToolCountView, TOOL_COUNT_VIEW } from "./mcpToolCountView";

export type McpCardMenuAction = (typeof MCP_CARD_MENU)[keyof typeof MCP_CARD_MENU];

export interface McpServerCardProps {
  server: McpServerSummary;
  busy: boolean;
  /** 本页启用后的后台预热还没返回（见 `useMcpWarmUp`）。 */
  warming?: boolean;
  onOpen: () => void;
  onToggle: (next: boolean) => void;
  onMenu: (action: McpCardMenuAction) => void;
}

const stop = (event: SyntheticEvent) => event.stopPropagation();

/**
 * 能力中心 › MCP 与「已装载 › 全部」共用的服务器卡片：外壳复用技能卡片，点卡片打开详情；
 * 开关与更多菜单不冒泡。
 */
export function McpServerCard({
  server,
  busy,
  warming,
  onOpen,
  onToggle,
  onMenu,
}: McpServerCardProps) {
  const { t } = useTranslation("skills");
  // 待信任的服务器即使记录是启用的也不会启动，开关按「没在用」显示，打开即走确认卡。
  const on = server.enabled && server.status !== STATUS_UNTRUSTED;
  const pendingTools = server.newToolCount + server.changedToolCount;
  const toolView = mcpToolCountView(server, warming === true);
  const entries: readonly (Omit<MoreMenuItem, "id" | "onSelect"> & { id: McpCardMenuAction })[] = [
    { id: MCP_CARD_MENU.EDIT, label: t("mcp.card.menu.edit") },
    { id: MCP_CARD_MENU.RESTART, label: t("mcp.card.menu.restart"), disabled: busy },
    { id: MCP_CARD_MENU.LOGS, label: t("mcp.card.menu.logs") },
    { id: MCP_CARD_MENU.DELETE, label: t("mcp.overview.delete"), danger: true, disabled: busy },
  ];
  const menuItems: MoreMenuItem[] = entries.map((item) => ({
    ...item,
    onSelect: () => onMenu(item.id),
  }));

  return (
    <div
      data-testid="mcp-server-card"
      data-server-id={server.id}
      className={MCP_CARD_WRAPPER_CLASS}
    >
      <SkillCatalogCard
        title={server.name}
        onClick={onOpen}
        leading={<Server size={MCP_ICON_SIZE} className="mt-1 shrink-0 text-fg-muted" />}
        badge={
          <StatusTag tone={STATUS_TONE[server.status]}>
            {t(`mcp.status.${server.status}`)}
          </StatusTag>
        }
        meta={
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <ToneTag tone="neutral">
                {t(`mcp.transport.${server.transport}`, server.transport)}
              </ToneTag>
              <ToneTag tone="info">{t(`mcp.tier.${server.tier}`, server.tier)}</ToneTag>
              {pendingTools > 0 && (
                <ToneTag tone="warning">
                  {t("mcp.row.pendingTools", { count: pendingTools })}
                </ToneTag>
              )}
            </div>
            {server.lastError ? (
              <p
                data-testid="mcp-card-error"
                className={`${CATALOG_CLAMP_TEXT_CLASS} text-caption text-danger`}
              >
                {mcpCodedErrorText(t, server.lastError)}
              </p>
            ) : (
              <p className={`${CATALOG_CLAMP_TEXT_CLASS} text-caption text-fg-muted`}>
                {server.description || t("mcp.card.noDescription")}
              </p>
            )}
            {server.policyRule && (
              <p className="truncate text-micro text-fg-subtle">
                {t(`mcp.policyRule.${server.policyRule}`, server.policyRule)}
              </p>
            )}
          </div>
        }
        footer={
          <>
            {toolView === TOOL_COUNT_VIEW.CONNECTING ? (
              <span
                data-testid={TEST_ID_CARD_TOOLS_CONNECTING}
                className="mr-auto flex min-w-0 items-center gap-1 self-center text-caption text-fg-subtle"
              >
                <Loader2 size={MCP_ICON_SIZE} className="shrink-0 animate-spin" />
                <span className="truncate">{t("mcp.tools.connecting", { name: server.name })}</span>
              </span>
            ) : (
              <span className="mr-auto self-center font-mono text-caption tabular-nums text-fg-subtle">
                {toolView === TOOL_COUNT_VIEW.NOT_FETCHED
                  ? t("mcp.row.toolsNotFetched")
                  : t("mcp.row.toolCount", { count: server.toolCount })}
              </span>
            )}
            <span className="flex items-center gap-1" onClick={stop} onKeyDown={stop}>
              <Switch
                checked={on}
                disabled={busy}
                onChange={onToggle}
                ariaLabel={t("mcp.row.toggle", { name: server.name })}
                size="sm"
              />
              <MoreMenu label={t("mcp.card.more", { name: server.name })} items={menuItems} />
            </span>
          </>
        }
      />
    </div>
  );
}
