import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy } from "../../shared/ui/icons";
import { logger } from "../../platform/log";
import { SecretInput } from "../../shared/ui/SecretInput";
import { ACCOUNT_PROBLEM_KEYS, type AccountHealth } from "./accountHealth";
import { DetailBox, DetailNotice, type DetailTabProps } from "./AccountDetailParts";
import { chatScopeView, directionKeys } from "./channelCatalog";
import { channelErrorHuman } from "./channelErrorHuman";
import { ChannelSecretUrlInput } from "./ChannelSecretField";
import { channelSecretInvalid, channelSecretReady } from "./channelSecret";
import { ConnectionTestRow } from "./ConnectionTestRow";
import { isValidProxyUrl, proxyUrlForConfig } from "./channelProxy";
import {
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_BUTTON_SOFT_CLASS,
  RC_INPUT_CLASS,
  RC_KV_CLASS,
} from "./remoteControlStyles";
import { SlackTokenFields } from "./SlackTokenFields";
import { useConnectionTest } from "./useConnectionTest";

const ICON = 12;

/** 登录失效 / 缺凭据时写在凭据（登录方式）区上方的那一句。 */
function credentialNoticeKey(health: AccountHealth, qrLogin: boolean): string | null {
  if (health.tag !== "expired" && health.tag !== "attention") return null;
  // 扫码渠道无论缺凭据还是失效，修法都是重新扫码；填凭据的渠道缺 / 读不到凭据时说具体原因。
  if (qrLogin) return "channel.detail.expiredQrBody";
  if (health.tag === "attention" && health.problem) return ACCOUNT_PROBLEM_KEYS[health.problem];
  return "channel.detail.expiredCredentialBody";
}

/**
 * 详情「连接与凭据」：连接信息（原始 ID 单独一行可复制，L4）、凭据（按渠道来，H3；
 * 已保存时「留空表示不改」，H9）、测试连接（H10）、代理（失焦保存并自动重连，H4）。
 *
 * 要两枚令牌的渠道（Slack）改凭据时用和向导同一组输入框：宿主只收两枚令牌拼成的那一份凭据，
 * 单个密码框贴什么都会被拒收。
 *
 * 没有顶部横幅：状态说明写在能修复它的区块里——登录失效 / 缺凭据在凭据（登录方式）区，
 * 连不上在「连接」区（带「立即重试」）；没选模型由 Agent 页签的模型项自己说，停用在「高级」。
 */
export function AccountDetailConnTab({
  account,
  entry,
  health,
  busy,
  patch,
  secretPresent,
  autoTest,
  connectorBusy,
  onSaveSecret,
  onRescan,
  onRetry,
}: DetailTabProps & {
  secretPresent: boolean;
  autoTest: boolean;
  connectorBusy: boolean;
  onSaveSecret: (secret: string) => Promise<boolean>;
  onRescan: () => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation("kb");
  const scope = chatScopeView(entry);
  const qrLogin = entry?.qrLogin ?? false;
  const test = useConnectionTest(account.provider, account.account_id);
  const [secretDraft, setSecretDraft] = useState("");
  // 保存成功后换 key 重挂双令牌输入框：它自己持有两个框的内容，清空只能靠重挂。
  const [secretEpoch, setSecretEpoch] = useState(0);
  const twoTokens = entry?.kind === "slack";
  const urlSecret = entry?.secretIsUrl ?? false;
  const [proxyDraft, setProxyDraft] = useState(account.proxy_url ?? "");
  const [copied, setCopied] = useState(false);
  const { run: runTest } = test;
  useEffect(() => {
    if (autoTest) void runTest();
  }, [autoTest, runTest]);

  // 机器人 ID 与一对一渠道对方的原始 ID 属于这次配对，不是名字：单独一行、灰色等宽（F3 / L4）。
  const sessions = account.outbound_peer_allowlist ?? [];
  const rawIds = [account.account_id, ...(scope.dmOnly ? sessions.map((s) => s.peer_id) : [])];
  const copyId = () => {
    navigator.clipboard
      .writeText(account.account_id)
      .then(() => setCopied(true))
      .catch((reason: unknown) => logger.warn("[remote-control] copy id failed", reason));
  };
  const saveSecret = () => {
    void onSaveSecret(secretDraft).then((ok) => {
      if (!ok) return;
      setSecretDraft("");
      setSecretEpoch((epoch) => epoch + 1);
    });
  };
  const credentialNotice = credentialNoticeKey(health, qrLogin);
  const unreachable =
    health.tag === "unreachable" || (health.tag === "connecting" && health.problem !== null);
  const proxyInvalid = !isValidProxyUrl(proxyDraft);
  const commitProxy = () => {
    const next = proxyUrlForConfig(proxyDraft);
    if (proxyInvalid || next === (account.proxy_url ?? null)) return;
    void patch({ proxy_url: next }).then((ok) => {
      if (ok) onRetry();
    });
  };

  return (
    <div className="space-y-3">
      <DetailBox
        title={t("channel.detail.connection")}
        aside={
          unreachable && health.retry ? (
            <button
              type="button"
              disabled={connectorBusy}
              onClick={onRetry}
              className={CHAT_BUTTON_SOFT_CLASS}
            >
              {t("channel.statusBar.retry")}
            </button>
          ) : undefined
        }
      >
        {unreachable && <DetailNotice>{channelErrorHuman(health.code, t)}</DetailNotice>}
        <dl className={RC_KV_CLASS}>
          <dt className="text-caption text-fg-muted">{t("channel.remoteControl.rawIds")}</dt>
          <dd className="flex min-w-0 items-center gap-1.5">
            <span
              data-selectable="true"
              aria-label={t("channel.remoteControl.rawIds")}
              className="min-w-0 break-all font-mono text-caption text-fg-secondary"
            >
              {rawIds.join(" · ")}
            </span>
            <button
              type="button"
              onClick={copyId}
              aria-label={t("channel.detail.copyId")}
              title={t("channel.detail.copyId")}
              className="shrink-0 rounded-chat-tag p-1 text-fg-muted hover:bg-chat-hover"
            >
              {copied ? <Check size={ICON} /> : <Copy size={ICON} />}
            </button>
          </dd>
          {entry && (
            <>
              <dt className="text-caption text-fg-muted">{t("channel.direction.label")}</dt>
              <dd className="text-caption text-fg-secondary">
                {t(directionKeys(entry).label)} · {t(scope.labelKey)}
              </dd>
            </>
          )}
        </dl>
        {entry && <p className="mt-3 text-caption text-fg-muted">{t(directionKeys(entry).hint)}</p>}
      </DetailBox>

      <DetailBox
        title={t("channel.remoteControl.credentialTitle")}
        aside={
          qrLogin ? undefined : t(secretPresent ? "channel.secretPresent" : "channel.secretMissing")
        }
      >
        {credentialNotice && <DetailNotice>{t(credentialNotice)}</DetailNotice>}
        {qrLogin ? (
          <>
            <p className="mb-3 text-caption text-fg-muted">
              {t("channel.remoteControl.reauthorizeHint")}
            </p>
            <button
              type="button"
              onClick={onRescan}
              className={
                health.tag === "expired" ? CHAT_BUTTON_PRIMARY_CLASS : CHAT_BUTTON_SOFT_CLASS
              }
            >
              {t("channel.detail.rescanLogin")}
            </button>
          </>
        ) : twoTokens ? (
          <>
            {secretPresent && (
              <p className="text-caption text-fg-muted">{t("channel.detail.secretKeepBoth")}</p>
            )}
            <SlackTokenFields key={secretEpoch} onSecret={setSecretDraft} />
            <div className="mt-3 flex justify-end">
              <button
                type="button"
                disabled={busy || secretDraft.length === 0}
                onClick={saveSecret}
                className={CHAT_BUTTON_PRIMARY_CLASS}
              >
                {t("channel.saveSecret")}
              </button>
            </div>
            <p className="mt-1.5 text-caption text-fg-muted">
              {t("channel.remoteControl.credentialHint")}
            </p>
          </>
        ) : (
          <>
            {/* 地址型凭据独占一行、按钮放到下面：长地址要整串看得见。 */}
            <div className={urlSecret ? "space-y-2" : "flex items-center gap-2"}>
              {urlSecret ? (
                <ChannelSecretUrlInput
                  value={secretDraft}
                  onValue={setSecretDraft}
                  invalid={channelSecretInvalid(entry, secretDraft)}
                  ariaLabel={t("channel.wizard.secretLabel.webhook")}
                  placeholder={secretPresent ? t("channel.detail.secretKeep") : undefined}
                />
              ) : (
                <SecretInput
                  value={secretDraft}
                  placeholder={t(
                    secretPresent ? "channel.detail.secretKeep" : "channel.secretPlaceholder",
                  )}
                  spellCheck={false}
                  aria-label={t("channel.secret")}
                  onChange={(event) => setSecretDraft(event.target.value)}
                  className={`${RC_INPUT_CLASS} font-mono`}
                />
              )}
              <div className={urlSecret ? "flex justify-end" : "contents"}>
                <button
                  type="button"
                  disabled={busy || !channelSecretReady(entry, secretDraft)}
                  onClick={saveSecret}
                  className={CHAT_BUTTON_PRIMARY_CLASS}
                >
                  {t("channel.saveSecret")}
                </button>
              </div>
            </div>
            <p className="mt-1.5 text-caption text-fg-muted">
              {t("channel.remoteControl.credentialHint")}
            </p>
          </>
        )}
        <ConnectionTestRow
          state={test.state}
          disabled={connectorBusy}
          hintKey={
            entry?.direction === "sendOnly" ? "channel.test.webhookHint" : "channel.test.hint"
          }
          onRun={() => void test.run()}
        />
      </DetailBox>

      {entry?.proxyField && (
        <DetailBox title={t("channel.proxy.label")}>
          <input
            value={proxyDraft}
            spellCheck={false}
            aria-label={t("channel.proxy.label")}
            placeholder={t("channel.proxy.placeholder")}
            aria-invalid={proxyInvalid || health.tag === "unreachable"}
            onChange={(event) => setProxyDraft(event.target.value)}
            onBlur={commitProxy}
            className={`${RC_INPUT_CLASS} font-mono`}
          />
          <p className={`mt-1.5 text-caption ${proxyInvalid ? "text-danger" : "text-fg-muted"}`}>
            {t(proxyInvalid ? "channel.proxy.invalid" : "channel.detail.proxyHint")}
          </p>
        </DetailBox>
      )}
    </div>
  );
}
