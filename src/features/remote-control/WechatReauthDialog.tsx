import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "../../shared/ui/icons";
import type { ChannelConfig, ConnectorAccountConfig } from "../../generated/commands";
import {
  cancelWechatQr,
  createWechatAccount,
  reauthorizeWechatAccount,
  restartConnector,
} from "../../api/channel";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { ChannelErrorNotice } from "./ChannelErrorNotice";
import { channelFailureOf, type ChannelFailure } from "./channelErrorHuman";
import { ConnectionModelField } from "./ConnectionModelField";
import { resolveRemotePermission } from "./remotePermission";
import { CHAT_BUTTON_PRIMARY_CLASS, CHAT_BUTTON_SOFT_CLASS } from "./remoteControlStyles";
import { WechatQrStep } from "./WechatQrStep";

const SPINNER_SIZE = 14;
/** 宿主 `channel/codes.rs`：重扫的号与原账号不同，凭据暂存着等用户选。 */
export const REAUTH_IDENTITY_CHANGED = "CHANNEL_REAUTH_IDENTITY_CHANGED";
/** 0.4.6 之前的旧码名，宿主已不再产生，再认一个版本。 */
export const LEGACY_WECHAT_REAUTH_IDENTITY_CHANGED = "CHANNEL_WECHAT_REAUTH_IDENTITY_CHANGED";
const IDENTITY_CHANGED_CODES: ReadonlySet<string> = new Set([
  REAUTH_IDENTITY_CHANGED,
  LEGACY_WECHAT_REAUTH_IDENTITY_CHANGED,
]);

type SaveMode = "reauth" | "replace" | "add";

/**
 * 已有微信账号的「重新扫码」：只有扫码这一步（用户 11-05 反馈 F2）。
 *
 * 扫完在**这张卡片**上原位换凭据（`channel_wechat_account_reauthorize`，显式带上
 * `account_id`）：iLink 每次扫码都换一个 bot id，按 bot id 找账号会多出一张新卡片。权限档、
 * 模型、会话名单、放行方式、外发文件都不动。账号原本没选模型时才在这里补选一次。
 *
 * 扫码人换了微信号时宿主不直接替换，这一屏给二选一：替换这张卡片，或用刚扫到的凭据新增一张
 * （不用再扫）。取消即让宿主丢掉暂存的凭据。
 */
export function WechatReauthDialog({
  account,
  onClose,
  onConfigured,
}: {
  account: ConnectorAccountConfig;
  onClose: () => void;
  onConfigured: (config: ChannelConfig) => void;
}) {
  const { t } = useTranslation("kb");
  const [modelKey, setModelKey] = useState(account.model_key ?? "");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ChannelFailure | null>(null);
  const [identityChanged, setIdentityChanged] = useState(false);
  const [lastMode, setLastMode] = useState<SaveMode>("reauth");
  // 已确认、还没被保存掉的扫码会话；关掉对话框时由这里通知宿主丢弃凭据。
  const heldSession = useRef<string | null>(null);

  const persist = (mode: SaveMode, model: string): Promise<ChannelConfig> => {
    if (mode === "add") {
      return createWechatAccount(resolveRemotePermission(account.permission), model);
    }
    const pickedModel = account.model_key ? null : model;
    return reauthorizeWechatAccount(account.account_id, pickedModel, mode === "replace");
  };

  const save = async (mode: SaveMode, model: string) => {
    if (!model || busy) return;
    setBusy(true);
    setError(null);
    setLastMode(mode);
    try {
      const saved = await persist(mode, model);
      heldSession.current = null;
      onConfigured(saved);
      // 新凭据只随连接器的启动帧注入，旧进程不会热加载。
      await restartConnector();
      onClose();
    } catch (reason) {
      const failure = channelFailureOf(reason);
      if (failure.code !== null && IDENTITY_CHANGED_CODES.has(failure.code)) {
        setIdentityChanged(true);
      } else {
        setError(failure);
      }
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    if (heldSession.current) void cancelWechatQr(heldSession.current);
    heldSession.current = null;
    onClose();
  };

  return (
    <AppModal onClose={close}>
      <AppModalHeader
        title={t("channel.reauth.title")}
        description={t("channel.reauth.hint")}
        closeLabel={t("channel.mobile.close")}
      />
      <AppModalBody>
        <WechatQrStep
          onConfirmed={(_botId, sessionId) => {
            heldSession.current = sessionId;
            setConfirmed(true);
            void save("reauth", modelKey);
          }}
        />
        {!account.model_key && (
          <div className="mt-4">
            <ConnectionModelField
              value={modelKey}
              onChange={(next) => {
                setModelKey(next);
                if (confirmed && !identityChanged) void save("reauth", next);
              }}
            />
          </div>
        )}
        {identityChanged && (
          <p className="mt-3 text-caption text-fg-secondary">
            {t("channel.reauth.identityChanged")}
          </p>
        )}
        {busy && (
          <p className="mt-3 flex items-center gap-2 text-caption text-fg-muted">
            <Loader2 size={SPINNER_SIZE} className="animate-spin" />
            {t("channel.reauth.saving")}
          </p>
        )}
        {error && <ChannelErrorNotice failure={error} className="mt-3" />}
      </AppModalBody>
      {identityChanged ? (
        <AppModalFooter>
          <button type="button" disabled={busy} onClick={close} className={CHAT_BUTTON_SOFT_CLASS}>
            {t("channel.reauth.cancel")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void save("add", modelKey)}
            className={CHAT_BUTTON_SOFT_CLASS}
          >
            {t("channel.reauth.addNew")}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void save("replace", modelKey)}
            className={CHAT_BUTTON_PRIMARY_CLASS}
          >
            {t("channel.reauth.replace")}
          </button>
        </AppModalFooter>
      ) : (
        // 凭据还在宿主内存里等保存（写 keyring 失败时不丢），重试不必再扫一遍。
        error &&
        confirmed && (
          <AppModalFooter>
            <button
              type="button"
              disabled={busy}
              onClick={() => void save(lastMode, modelKey)}
              className={CHAT_BUTTON_PRIMARY_CLASS}
            >
              {t("channel.statusBar.retry")}
            </button>
          </AppModalFooter>
        )
      )}
    </AppModal>
  );
}
