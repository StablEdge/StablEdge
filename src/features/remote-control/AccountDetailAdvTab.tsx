import { useTranslation } from "react-i18next";
import { Copy } from "../../shared/ui/icons";
import { DetailBox, DetailNotice, DetailRow, type DetailTabProps } from "./AccountDetailParts";
import { CHAT_BUTTON_SOFT_CLASS, RC_DANGER_BUTTON_CLASS, RC_KV_CLASS } from "./remoteControlStyles";

/**
 * 详情「高级」：诊断信息（可复制；入站 / 出站计数宿主还没给，见报告）+ 危险操作（停用、删除——
 * 删除要输入账号 ID 确认，由页面弹出）。
 */
export function AccountDetailAdvTab({
  account,
  health,
  busy,
  patch,
  onCopyDiagnostics,
  onDelete,
}: DetailTabProps & { onCopyDiagnostics: () => void; onDelete: () => void }) {
  const { t } = useTranslation("kb");
  const enabled = account.enabled !== false;
  return (
    <div className="space-y-3">
      <DetailBox
        title={t("channel.access.diagnostics")}
        aside={
          <button type="button" onClick={onCopyDiagnostics} className={CHAT_BUTTON_SOFT_CLASS}>
            <Copy size={12} />
            {t("channel.access.copyDiagnostics")}
          </button>
        }
      >
        <dl className={`${RC_KV_CLASS} font-mono text-caption`}>
          <dt className="text-fg-muted">account_id</dt>
          <dd data-selectable="true" className="break-all text-fg-secondary">
            {account.account_id}
          </dd>
          <dt className="text-fg-muted">provider</dt>
          <dd className="text-fg-secondary">{account.provider}</dd>
          <dt className="text-fg-muted">state</dt>
          <dd className="text-fg-secondary">{health.tag ?? "—"}</dd>
          <dt className="text-fg-muted">error</dt>
          <dd className="break-all text-fg-secondary">{health.code ?? "—"}</dd>
        </dl>
        <p className="mt-2.5 text-caption text-fg-muted">{t("channel.access.diagnosticsDesc")}</p>
      </DetailBox>
      <DetailBox title={<span className="text-danger">{t("channel.detail.dangerZone")}</span>}>
        {health.tag === "disabled" && (
          <DetailNotice tone="muted">{t("channel.card.disabledHint")}</DetailNotice>
        )}
        <div className="space-y-3">
          <DetailRow
            title={t(enabled ? "channel.card.disable" : "channel.statusBar.enable")}
            hint={t("channel.detail.disableHint")}
          >
            <button
              type="button"
              disabled={busy}
              onClick={() => void patch({ enabled: !enabled })}
              className={CHAT_BUTTON_SOFT_CLASS}
            >
              {t(enabled ? "channel.card.disable" : "channel.statusBar.enable")}
            </button>
          </DetailRow>
          <DetailRow title={t("channel.removeAccount")} hint={t("channel.detail.deleteHint")}>
            <button
              type="button"
              disabled={busy}
              onClick={onDelete}
              className={RC_DANGER_BUTTON_CLASS}
            >
              {t("channel.card.delete")}
            </button>
          </DetailRow>
        </div>
      </DetailBox>
    </div>
  );
}
