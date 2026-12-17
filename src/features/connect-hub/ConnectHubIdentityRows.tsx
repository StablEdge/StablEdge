/**
 * 平台卡里的身份行：代码托管账号、插件凭据（飞书项目）、IM 渠道账号。
 *
 * 每行都是「谁 → 来自哪 → 各项能力的状态」，右侧一个「管理」跳到真正能改它的页面；
 * 总览页自己不改账号。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ShieldAlert } from "../../shared/ui/icons";
import type { ConnectIdentity, ConnectorAccountConfig } from "../../generated/commands";
import { StatusTag } from "../../shared/ui/StatusTag";
import {
  ACCOUNT_TAG_KEYS,
  healthOf,
  type AccountHealthContext,
} from "../remote-control/accountHealth";
import { cardTagTone } from "../remote-control/accountTone";
import { requestRemoteControlPage } from "../remote-control/remoteControlPageRequestStore";
import { openForgeAccountsSettings } from "../settings/tabs/access/forgeAccountNav";
import { ForgeCliCheckNote } from "../settings/tabs/access/ForgeCliCheckNote";
import { HUB_I18N_NAMESPACES, PLUGIN_CREDENTIAL_SOURCE } from "./connectHubModel";
import { bindingSettingsTab, openSettingsTab } from "./connectHubNav";
import { HubButton, HubCapabilityLines } from "./ConnectHubParts";

/** 行里各段说明之间的分隔。 */
const META_SEPARATOR = " · ";

export function HubIdentityShell({
  testId,
  title,
  tags,
  meta,
  children,
  actions,
}: {
  testId: string;
  title: ReactNode;
  tags?: ReactNode;
  meta?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div data-testid={testId} className="flex items-start justify-between gap-4">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-2 text-body text-fg">
          <span className="min-w-0 truncate">{title}</span>
          {tags}
        </div>
        {meta ? <div className="truncate text-caption text-fg-muted">{meta}</div> : null}
        {children}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** 代码托管账号。 */
export function HubForgeIdentityRow({ identity }: { identity: ConnectIdentity }) {
  const { t } = useTranslation(HUB_I18N_NAMESPACES);
  const meta = [
    identity.host,
    identity.host && !identity.official ? t("connectHub.identity.selfHosted") : null,
    t(`connectHub.source.${identity.source}`),
  ].filter(Boolean);
  return (
    <HubIdentityShell
      testId="connect-hub-forge-identity"
      title={identity.displayName ?? identity.host ?? t("connectHub.identity.unnamed")}
      tags={
        identity.insecureHttp ? (
          <span
            className="flex shrink-0 items-center gap-0.5 text-micro text-warning"
            title={t("forge.insecureTitle")}
          >
            <ShieldAlert size={12} aria-hidden="true" />
            {t("forge.insecure")}
          </span>
        ) : null
      }
      meta={meta.join(META_SEPARATOR)}
      actions={
        <HubButton link testId="connect-hub-identity-manage" onClick={openForgeAccountsSettings}>
          {t("connectHub.action.manage")}
        </HubButton>
      }
    >
      <ForgeCliCheckNote issue={identity.cliCheckIssue} />
      {identity.missingScopes.length > 0 ? (
        <div className="truncate text-caption text-warning">
          {t("forge.missingScopes", { scopes: identity.missingScopes.join(", ") })}
        </div>
      ) : null}
      <HubCapabilityLines capabilities={identity.capabilities} />
    </HubIdentityShell>
  );
}

/** 插件凭据（飞书项目）：在「任务同步」页填写和更换。 */
export function HubPluginIdentityRow({ identity }: { identity: ConnectIdentity }) {
  const { t } = useTranslation(HUB_I18N_NAMESPACES);
  const tab = bindingSettingsTab("issue_sync");
  const sourceLabel = t(`connectHub.source.${PLUGIN_CREDENTIAL_SOURCE}`);
  return (
    <HubIdentityShell
      testId="connect-hub-plugin-identity"
      title={identity.displayName ?? sourceLabel}
      meta={identity.displayName ? sourceLabel : null}
      actions={
        tab ? (
          <HubButton link testId="connect-hub-identity-manage" onClick={() => openSettingsTab(tab)}>
            {t("connectHub.action.manage")}
          </HubButton>
        ) : null
      }
    >
      <HubCapabilityLines capabilities={identity.capabilities} />
    </HubIdentityShell>
  );
}

/**
 * IM 渠道账号：状态与远端控制页同一套判断（`healthOf`），不在这里另算一遍。
 * `context` 为空表示远端控制的状态还没读到，这时只列账号、不标状态。
 */
export function HubChannelIdentityRow({
  account,
  context,
  role,
}: {
  account: ConnectorAccountConfig;
  context: AccountHealthContext | null;
  /** 这个账号是什么身份（飞书卡上写「消息机器人」）；不用区分的渠道不给。 */
  role?: string | null;
}) {
  const { t } = useTranslation(HUB_I18N_NAMESPACES);
  const tag = context ? healthOf(account, context).tag : null;
  return (
    <HubIdentityShell
      testId="connect-hub-channel-identity"
      title={account.account_id}
      meta={role ?? null}
      tags={
        tag ? (
          <StatusTag tone={cardTagTone(tag)}>{t(`kb:${ACCOUNT_TAG_KEYS[tag]}`)}</StatusTag>
        ) : null
      }
      actions={
        <HubButton
          link
          testId="connect-hub-identity-manage"
          onClick={() => requestRemoteControlPage(account.account_id)}
        >
          {t("connectHub.action.manage")}
        </HubButton>
      }
    />
  );
}
