/**
 * GitHub 设备码登录弹窗（Q335）：显示 user_code 与验证地址（一键复制、系统浏览器打开），
 * 按宿主给的节奏查询结果（`useDeviceFlowPolling`，查询只跟着这一次登录走）；关闭即取消
 * （宿主停止轮询）。令牌不经过前端。
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, ExternalLink, KeyRound } from "../../../../shared/ui/icons";
import type { ForgeOAuthStart } from "../../../../generated/commands";
import { copyText } from "../../../../components/Chat/messageText";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../../shared/ui/AppModal";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { cancelDeviceFlow } from "../../../git-actions/forgeOnboard";
import { openUrl } from "../../../git-actions/forgeStore";
import { useDeviceFlowPolling } from "./useDeviceFlowPolling";

const BTN = "rounded-chat-control px-3 py-1.5 text-body transition-colors disabled:opacity-50";
/** 「已复制」恢复为「复制」的延时。 */
const COPIED_RESET_MS = 2_000;

export function ForgeDeviceFlowDialog({
  start,
  onDone,
  onClose,
}: {
  start: ForgeOAuthStart;
  /** 登录成功（账号已写入）。 */
  onDone: () => void;
  /** 取消或关闭。 */
  onClose: () => void;
}) {
  const { t } = useTranslation(["settings", "workspace"]);
  const { error, isFinished } = useDeviceFlowPolling(start, onDone);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const userCode = start.userCode ?? "";

  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  const close = () => {
    if (!isFinished()) cancelDeviceFlow(start.flowId);
    onClose();
  };

  const copyCode = async () => {
    const ok = await copyText(userCode);
    setCopied(ok);
    if (copiedTimer.current) clearTimeout(copiedTimer.current);
    if (ok) copiedTimer.current = setTimeout(() => setCopied(false), COPIED_RESET_MS);
  };

  return (
    <AppModal variant="compact" onClose={close}>
      <AppModalHeader
        icon={<KeyRound size={18} />}
        title={t("forge.device.title")}
        description={t("forge.device.desc")}
        closeLabel={t("forge.form.cancel")}
      />
      <AppModalBody className="space-y-3">
        <div className="flex items-center gap-2">
          <code
            data-testid="forge-device-code"
            className="flex-1 select-all rounded-chat-control bg-surface-active px-3 py-2 text-center font-mono text-subtitle tracking-widest text-fg"
          >
            {userCode}
          </code>
          <button
            type="button"
            data-testid="forge-device-copy"
            onClick={() => void copyCode()}
            className={`${BTN} flex items-center gap-1 text-fg-muted hover:bg-surface-hover hover:text-fg`}
          >
            <Copy size={14} /> {copied ? t("forge.device.copied") : t("forge.device.copy")}
          </button>
        </div>
        <button
          type="button"
          data-testid="forge-device-open"
          onClick={() => openUrl(start.verificationUrl)}
          className="flex items-center gap-1 text-body text-brand hover:text-brand-hover"
        >
          <ExternalLink size={14} /> {t("forge.device.open", { url: start.verificationUrl })}
        </button>
        {error ? (
          <InlineAlert tone="danger">
            <span title={error.detail}>{t(`workspace:${error.key}`, error.params)}</span>
          </InlineAlert>
        ) : (
          <div className="flex items-center gap-2 text-caption text-fg-subtle">
            <RingSpinner size={12} /> {t("forge.device.waiting")}
          </div>
        )}
      </AppModalBody>
      <AppModalFooter>
        <button
          type="button"
          data-testid="forge-device-cancel"
          onClick={close}
          className={`${BTN} text-fg-muted hover:bg-surface-hover hover:text-fg`}
        >
          {error ? t("forge.device.close") : t("forge.form.cancel")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
