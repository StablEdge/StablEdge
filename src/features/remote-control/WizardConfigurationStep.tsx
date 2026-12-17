import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ExternalLink } from "../../shared/ui/icons";
import type { ConnectorAccountConfig, RemotePermission } from "../../generated/commands";
import { openExternal } from "../../platform/shell";
import { ChannelGuideTemplate } from "./ChannelGuideTemplate";
import { ChannelProxyField } from "./ChannelProxyField";
import { ChannelSecretField } from "./ChannelSecretField";
import { proxyUrlForConfig } from "./channelProxy";
import { ConnectionModelField } from "./ConnectionModelField";
import {
  OFFERED_CHANNELS,
  directionKeys,
  type ChannelEntry,
  type ChannelKind,
} from "./channelCatalog";
import { RemoteControlConfirm } from "./RemoteControlConfirm";
import { RemotePermissionField } from "./RemotePermissionField";
import { useRemotePermissionLabel } from "./remotePermission";
import {
  CHAT_BUTTON_SOFT_CLASS,
  RC_BOX_CLASS,
  RC_BOX_TITLE_CLASS,
  RC_INPUT_CLASS,
} from "./remoteControlStyles";
import { WechatQrStep } from "./WechatQrStep";

/**
 * 向导当前填写内容 → 待创建的账号；适配器未接入的渠道返回 `null`。
 *
 * `entry.newAccount` 是渠道自己的默认字段（QQ 默认手动放行），原样展开：向导不必知道
 * 哪个渠道要什么默认值。它放在权限后、模型前，只覆盖宿主默认，不覆盖用户在本屏填的值。
 */
export function newAccountDraft(
  entry: ChannelEntry,
  form: { accountId: string; permission: RemotePermission; modelKey: string; proxyUrl: string },
): ConnectorAccountConfig | null {
  if (!entry.provider) return null;
  return {
    provider: entry.provider,
    account_id: form.accountId.trim(),
    enabled: true,
    permission: form.permission,
    outbound_peer_allowlist: [],
    ...entry.newAccount,
    model_key: form.modelKey,
    ...(entry.proxyField ? { proxy_url: proxyUrlForConfig(form.proxyUrl) } : {}),
  };
}

export interface WizardConfigurationStepProps {
  kind: ChannelKind;
  accountId: string;
  secret: string;
  permission: RemotePermission;
  modelKey: string;
  proxyUrl: string;
  onAccountId: (value: string) => void;
  onSecret: (value: string) => void;
  onPermission: (value: RemotePermission) => void;
  onModelKey: (value: string) => void;
  onProxyUrl: (value: string) => void;
  /** 扫码确认（只对扫码渠道）。不传时沿用 `onAccountId`。 */
  onScanConfirmed?: (botId: string) => void;
  /** 表单最下面的「测试连接」一行，由向导给（它要知道建号和测试的进度）。 */
  testRow?: ReactNode;
}

/** 向导第二步「配置并测试」：左栏是在平台那边要做的，右栏是本机要填的。 */
export function WizardConfigurationStep(props: WizardConfigurationStepProps) {
  const entry = OFFERED_CHANNELS.find((item) => item.kind === props.kind) ?? OFFERED_CHANNELS[0];
  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,5fr)_minmax(0,6fr)] gap-4">
      <OfficialSetupGuide entry={entry} />
      <ConnectionForm entry={entry} {...props} />
    </div>
  );
}

function OfficialSetupGuide({ entry }: { entry: ChannelEntry }) {
  const { t } = useTranslation("kb");
  const direction = directionKeys(entry);
  const platform = t(`channel.flow.${entry.kind}.name`);
  return (
    <section className="min-h-0 space-y-3 overflow-y-auto">
      <div className={RC_BOX_CLASS}>
        <h3 className={RC_BOX_TITLE_CLASS}>{t("channel.wizard.platformSide", { platform })}</h3>
        <ol className="space-y-2.5">
          {Array.from({ length: entry.steps }, (_, index) => (
            <li key={index} className="flex items-start gap-2 text-caption text-fg-secondary">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-chat-tag bg-chat-inset font-mono text-micro text-fg-muted">
                {index + 1}
              </span>
              <span className="min-w-0">{t(`channel.flow.${entry.kind}.step${index + 1}`)}</span>
            </li>
          ))}
        </ol>
        {entry.officialUrl && (
          <button
            type="button"
            onClick={() => void openExternal(entry.officialUrl)}
            className={`mt-3 ${CHAT_BUTTON_SOFT_CLASS}`}
          >
            <ExternalLink size={12} />
            {t(`channel.flow.${entry.kind}.official`)}
          </button>
        )}
        <ChannelGuideTemplate kind={entry.kind} />
      </div>
      <div className={`${RC_BOX_CLASS} text-caption`}>
        <p className="font-medium text-fg-secondary">{t(direction.label)}</p>
        <p className="mt-0.5 text-fg-muted">{t(direction.hint)}</p>
      </div>
    </section>
  );
}

function ConnectionForm({
  entry,
  accountId,
  secret,
  permission,
  modelKey,
  proxyUrl,
  onAccountId,
  onSecret,
  onPermission,
  onModelKey,
  onProxyUrl,
  onScanConfirmed,
  testRow,
}: WizardConfigurationStepProps & { entry: ChannelEntry }) {
  const { t } = useTranslation("kb");
  return (
    <section className="min-h-0 space-y-3 overflow-y-auto pr-1">
      {entry.qrLogin ? (
        <div className={RC_BOX_CLASS}>
          <h3 className={RC_BOX_TITLE_CLASS}>{t("channel.wizard.scanFormHint")}</h3>
          <WechatQrStep onConfirmed={onScanConfirmed ?? onAccountId} />
        </div>
      ) : (
        <div className={RC_BOX_CLASS}>
          <p className="mb-3 text-caption text-fg-muted">{t("channel.wizard.accountFormHint")}</p>
          <label className="block space-y-1.5">
            <span className="text-caption text-fg-secondary">
              {t(`channel.wizard.accountLabel.${entry.kind}`)}
            </span>
            <input
              autoFocus
              value={accountId}
              spellCheck={false}
              onChange={(event) => onAccountId(event.target.value)}
              className={`${RC_INPUT_CLASS} font-mono`}
            />
          </label>
          <ChannelSecretField kind={entry.kind} secret={secret} onSecret={onSecret} />
          <p className="mt-1.5 text-caption text-fg-subtle">{t("channel.secretHint")}</p>
          {entry.proxyField && <ChannelProxyField value={proxyUrl} onChange={onProxyUrl} />}
        </div>
      )}
      <AgentSettings
        entry={entry}
        permission={permission}
        modelKey={modelKey}
        onPermission={onPermission}
        onModelKey={onModelKey}
      />
      {testRow}
    </section>
  );
}

/**
 * Agent 设置折叠起来，摘要写明当前默认值（稿：只读 · 放行方式 · 模型）。没选模型时默认展开：
 * 模型是必填项，收着会让人找不到为什么「测试连接」点不了。改成「完全操作」要再确认一次（H8）。
 */
function AgentSettings({
  entry,
  permission,
  modelKey,
  onPermission,
  onModelKey,
}: {
  entry: ChannelEntry;
  permission: RemotePermission;
  modelKey: string;
  onPermission: (value: RemotePermission) => void;
  onModelKey: (value: string) => void;
}) {
  const { t } = useTranslation("kb");
  const permissionLabel = useRemotePermissionLabel();
  const [open, setOpen] = useState(() => modelKey.length === 0);
  const [confirmFull, setConfirmFull] = useState(false);
  const approval = t(
    entry.newAccount?.peer_approval === "manual"
      ? "channel.remoteControl.peerApprovalManual"
      : "channel.remoteControl.peerApprovalAuto",
  );
  const summary = [permissionLabel(permission), approval, modelKey || t("channel.model.required")]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className={RC_BOX_CLASS}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 text-left text-caption"
      >
        <span className="font-semibold text-fg-secondary">{t("channel.wizard.agentSettings")}</span>
        <span className="min-w-0 flex-1 truncate text-fg-muted">{summary}</span>
        <ChevronDown
          size={14}
          className={`shrink-0 text-fg-muted transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      {open && (
        <div className="mt-3 space-y-4">
          <ConnectionModelField value={modelKey} onChange={onModelKey} />
          <RemotePermissionField
            value={permission}
            onChange={(next) => (next === "full" ? setConfirmFull(true) : onPermission(next))}
          />
        </div>
      )}
      {confirmFull && (
        <RemoteControlConfirm
          danger
          title={t("channel.detail.fullConfirmTitle")}
          body={<p>{t("channel.permission.fullHint")}</p>}
          confirmLabel={t("channel.detail.fullConfirmOk")}
          onCancel={() => setConfirmFull(false)}
          onConfirm={() => {
            setConfirmFull(false);
            onPermission("full");
          }}
        />
      )}
    </div>
  );
}
