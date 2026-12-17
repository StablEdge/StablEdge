import { ShieldAlert, ShieldQuestion } from "./icons";
import { useTranslation } from "react-i18next";
import { useYieldPluginWindowTopmost } from "../hooks/useYieldPluginWindowTopmost";
import { InlineAlert } from "./InlineAlert";
import { ModalShell } from "./ModalShell";

/**
 * SSH 主机指纹确认弹窗（TOFU）。
 *
 * 两种模式（`mode`）：
 * - `unknown`：首次连接，展示指纹请用户核对后信任（正常路径，中性配色）。
 * - `mismatch`：指纹与既有信任记录不一致（可能中间人攻击），红色警告，
 *   确认按钮为危险样式——用户显式确认才覆盖旧指纹。
 *
 * 设置页测试连接与新建远程项目两处复用（工程化要求 F1–F3）。
 */
export function HostFingerprintDialog({
  mode,
  host,
  port,
  fingerprint,
  keyType,
  onTrust,
  onCancel,
  confirming = false,
}: {
  mode: "unknown" | "mismatch";
  host: string;
  port: number;
  fingerprint: string;
  keyType: string | null;
  onTrust: () => void;
  onCancel: () => void;
  /** 信任写入进行中：禁用按钮防重复提交。 */
  confirming?: boolean;
}) {
  const { t } = useTranslation("settings");
  const isMismatch = mode === "mismatch";
  useYieldPluginWindowTopmost();

  return (
    <ModalShell
      title={
        <span className="flex items-center gap-2">
          {isMismatch ? (
            <ShieldAlert size={16} className="text-danger" />
          ) : (
            <ShieldQuestion size={16} className="text-warning" />
          )}
          {isMismatch ? t("ssh.fingerprint.mismatchTitle") : t("ssh.fingerprint.unknownTitle")}
        </span>
      }
      onClose={onCancel}
      footer={
        <>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md px-3 py-1.5 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            {t("ssh.fingerprint.cancel")}
          </button>
          <button
            type="button"
            onClick={onTrust}
            disabled={confirming}
            className={`rounded-md px-3 py-1.5 text-body text-on-accent transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              isMismatch ? "bg-danger hover:opacity-90" : "bg-brand-500 hover:bg-brand-600"
            }`}
          >
            {isMismatch ? t("ssh.fingerprint.trustAnyway") : t("ssh.fingerprint.trust")}
          </button>
        </>
      }
    >
      <p className="mb-3 text-body text-fg-muted">
        {isMismatch ? t("ssh.fingerprint.mismatchDesc") : t("ssh.fingerprint.unknownDesc")}
      </p>
      <div className="space-y-1.5 rounded-lg border border-line bg-surface px-3 py-2.5">
        <div className="text-caption text-fg-muted">
          <span className="font-medium text-fg">{t("ssh.fingerprint.host")}</span> {host}:{port}
        </div>
        {keyType && (
          <div className="text-caption text-fg-muted">
            <span className="font-medium text-fg">{t("ssh.fingerprint.keyType")}</span> {keyType}
          </div>
        )}
        <div className="break-all font-mono text-caption text-fg">{fingerprint}</div>
      </div>
      {isMismatch && (
        <InlineAlert tone="danger" className="mt-3">
          {t("ssh.fingerprint.mismatchWarning")}
        </InlineAlert>
      )}
    </ModalShell>
  );
}
