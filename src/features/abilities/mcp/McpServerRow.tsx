import { useTranslation } from "react-i18next";
import { ChevronRight, Server } from "../../../shared/ui/icons";
import type { McpServerSummary } from "../../../generated/commands";
import { DataListRow } from "../../../shared/ui/dataList";
import { StatusTag } from "../../../shared/ui/StatusTag";
import { Switch } from "../../../shared/ui/Switch";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { MCP_ICON_SIZE, STATUS_TONE, STATUS_UNTRUSTED } from "./constants";
import { mcpCodedErrorText } from "./mcpApi";

/**
 * 列表里一行：名称、传输、档位、状态、工具数、开关；点行打开详情。
 * MCP 页已改用卡片（`McpServerCard`），本行留给需要列表形态的场景（如待办列表）复用。
 */
export function McpServerRow({
  server,
  busy,
  onOpen,
  onToggle,
}: {
  server: McpServerSummary;
  busy: boolean;
  onOpen: () => void;
  onToggle: (next: boolean) => void;
}) {
  const { t } = useTranslation("skills");
  // 待信任的服务器即使记录是启用的也不会启动，开关按「没在用」显示，打开即走确认卡。
  const on = server.enabled && server.status !== STATUS_UNTRUSTED;
  const pendingTools = server.newToolCount + server.changedToolCount;
  return (
    <DataListRow
      data-testid="mcp-server-row"
      data-server-id={server.id}
      onActivate={onOpen}
      activateLabel={t("mcp.row.open", { name: server.name })}
      trailing={
        <Switch
          checked={on}
          disabled={busy}
          onChange={onToggle}
          ariaLabel={t("mcp.row.toggle", { name: server.name })}
          size="sm"
        />
      }
    >
      <Server size={MCP_ICON_SIZE} className="shrink-0 text-fg-muted" />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-body font-medium text-fg">{server.name}</span>
          <ToneTag tone="neutral">
            {t(`mcp.transport.${server.transport}`, server.transport)}
          </ToneTag>
          <ToneTag tone="info">{t(`mcp.tier.${server.tier}`, server.tier)}</ToneTag>
          {pendingTools > 0 && (
            <ToneTag tone="warning">{t("mcp.row.pendingTools", { count: pendingTools })}</ToneTag>
          )}
        </span>
        {(server.description || server.lastError) && (
          <span
            className={`mt-0.5 block truncate text-caption ${
              server.lastError ? "text-danger" : "text-fg-muted"
            }`}
          >
            {server.lastError ? mcpCodedErrorText(t, server.lastError) : server.description}
          </span>
        )}
      </span>
      <span className="shrink-0 font-mono text-caption tabular-nums text-fg-subtle">
        {t("mcp.row.toolCount", { count: server.toolCount })}
      </span>
      <StatusTag tone={STATUS_TONE[server.status]} className="shrink-0">
        {t(`mcp.status.${server.status}`)}
      </StatusTag>
      {server.policyRule && (
        <span className="shrink-0 text-micro text-fg-subtle">
          {t(`mcp.policyRule.${server.policyRule}`, server.policyRule)}
        </span>
      )}
      <ChevronRight size={MCP_ICON_SIZE} className="shrink-0 text-fg-subtle" />
    </DataListRow>
  );
}
