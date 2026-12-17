import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PreviewConfirmDialog } from "../../../shared/ui/PreviewConfirmDialog";
import { McpServerDetailDialog } from "./McpServerDetailDialog";
import { McpTrustCardDialog } from "./McpTrustCardDialog";
import type { McpCardActions } from "./useMcpCardActions";

interface McpServerDialogsProps {
  actions: McpCardActions;
  /** 见 `useMcpServers().catalogTick`：详情的工具标签据此重读。 */
  catalogTick: number;
  reload: () => Promise<void>;
  /** 确认卡启用成功后的后台预热（见 `useMcpWarmUp`）。 */
  warmUp: (serverId: string) => void;
}

/**
 * MCP 卡片的三个弹窗：详情、删除确认、启用确认卡。MCP 页签与「已装载 › 全部」共用，
 * 两处不会同时挂载，弹窗状态由各自的 `useMcpCardActions` 管。
 */
export function McpServerDialogs({ actions, catalogTick, reload, warmUp }: McpServerDialogsProps) {
  const { t } = useTranslation("skills");
  const { detail, deleteTarget, trustId } = actions;
  // 确认卡启用后详情里的信任状态要重读：换 key 重建详情弹窗。
  const [trustEpoch, setTrustEpoch] = useState(0);

  return (
    <>
      {detail && (
        <McpServerDetailDialog
          key={`${detail.id}-${detail.tab}-${trustEpoch}`}
          serverId={detail.id}
          initialTab={detail.tab}
          catalogTick={catalogTick}
          onClose={actions.closeDetail}
          onChanged={() => void reload()}
          onRequestTrust={() => actions.requestTrust(detail.id)}
        />
      )}
      {deleteTarget && (
        <PreviewConfirmDialog
          title={t("mcp.overview.deleteTitle", { name: deleteTarget.name })}
          description={t("mcp.overview.deleteDescription")}
          cancelLabel={t("mcp.action.cancel")}
          confirmLabel={t("mcp.overview.delete")}
          danger
          confirming={actions.deleting}
          onCancel={actions.cancelDelete}
          onConfirm={() => void actions.confirmDelete()}
        >
          <p className="break-all text-caption text-fg-muted">{deleteTarget.name}</p>
        </PreviewConfirmDialog>
      )}
      {trustId && (
        <McpTrustCardDialog
          serverId={trustId}
          onClose={actions.closeTrust}
          onEnabled={() => {
            warmUp(trustId);
            actions.closeTrust();
            setTrustEpoch((n) => n + 1);
            void reload();
          }}
        />
      )}
    </>
  );
}
