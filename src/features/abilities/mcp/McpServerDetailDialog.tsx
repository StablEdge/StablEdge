import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { McpServerDetail } from "../../../generated/commands";
import { AppModal, AppModalBody, AppModalHeader } from "../../../shared/ui/AppModal";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { SegmentedChoice } from "../../../shared/ui/SegmentedChoice";
import { StatusTag } from "../../../shared/ui/StatusTag";
import {
  DETAIL_TAB_OVERVIEW,
  DETAIL_TABS,
  STATUS_TONE,
  TRANSPORT_STDIO,
  type McpDetailTab,
} from "./constants";
import { mcpApi, mcpErrorText } from "./mcpApi";
import { McpLogsTab } from "./McpLogsTab";
import { McpOverviewTab } from "./McpOverviewTab";
import { McpSecretsTab } from "./McpSecretsTab";
import { McpToolsTab } from "./McpToolsTab";

/** 服务器详情：概览 / 工具 / 密钥 / 日志四个标签。 */
export function McpServerDetailDialog({
  serverId,
  catalogTick,
  onClose,
  onChanged,
  onRequestTrust,
  initialTab = DETAIL_TAB_OVERVIEW,
}: {
  serverId: string;
  /** 宿主报这个服务器的目录变了时递增，工具标签据此重读。 */
  catalogTick: number;
  onClose: () => void;
  /** 配置 / 状态被改过，列表需要重读。 */
  onChanged: () => void;
  onRequestTrust: () => void;
  /** 打开时停在哪个标签（卡片菜单「查看日志」直接到日志）；只在挂载时生效。 */
  initialTab?: McpDetailTab;
}) {
  const { t } = useTranslation("skills");
  const [tab, setTab] = useState<McpDetailTab>(initialTab);
  const [detail, setDetail] = useState<McpServerDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setDetail(await mcpApi.getServer(serverId));
      setError(null);
    } catch (e) {
      setError(mcpErrorText(e));
    }
  }, [serverId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const changed = () => {
    void reload();
    onChanged();
  };

  return (
    <AppModal onClose={onClose} variant="workspace">
      <AppModalHeader
        title={detail?.summary.name ?? t("mcp.loading")}
        meta={
          detail && (
            <StatusTag tone={STATUS_TONE[detail.summary.status]}>
              {t(`mcp.status.${detail.summary.status}`)}
            </StatusTag>
          )
        }
        showClose
        closeLabel={t("mcp.action.close")}
      >
        <div className="mt-3">
          <SegmentedChoice<McpDetailTab>
            value={tab}
            onChange={setTab}
            ariaLabel={t("mcp.detail.tabs")}
            options={DETAIL_TABS.map((value) => ({ value, label: t(`mcp.detail.tab.${value}`) }))}
          />
        </div>
      </AppModalHeader>
      <AppModalBody className="space-y-3" scrollable>
        {error && (
          <InlineAlert tone="danger" role="alert">
            {error}
          </InlineAlert>
        )}
        {detail && tab === "overview" && (
          <McpOverviewTab
            detail={detail}
            onChanged={changed}
            onRequestTrust={onRequestTrust}
            onDeleted={() => {
              onChanged();
              onClose();
            }}
          />
        )}
        {detail && tab === "tools" && (
          <McpToolsTab detail={detail} catalogTick={catalogTick} onChanged={changed} />
        )}
        {detail && tab === "secrets" && (
          <McpSecretsTab
            serverId={serverId}
            transport={detail.record.draft.transport ?? TRANSPORT_STDIO}
            onChanged={changed}
          />
        )}
        {detail && tab === "logs" && <McpLogsTab serverId={serverId} />}
      </AppModalBody>
    </AppModal>
  );
}
