/**
 * 总览页的一张平台卡：平台 → 已连接的身份 → 每项能力的状态 → 各用途用的是谁。
 *
 * - 没有适配器的平台整张卡标「暂不支持」，不给添加入口；
 * - 读取失败标「读取失败」，已读到的照常显示，不当成「没有连接」；
 * - 添加账号走连接向导（`openConnectWizard`）：平台已定，代码托管直接从登录那一步开始；
 *   IM 平台的账号来自远端控制的状态，向导会换成远端控制现有的添加渠道向导；
 *   任务平台（飞书项目）平台级只有一份凭据，没连过才给「去连接」，也走向导；
 * - 飞书的两套凭据分在两张卡上（消息机器人、飞书项目），各写一句指向对方（`platformNoteKey`）。
 */
import { useTranslation } from "react-i18next";
import { Plus } from "../../shared/ui/icons";
import type { ConnectorAccountConfig, ConnectPlatformView } from "../../generated/commands";
import { StatusTag } from "../../shared/ui/StatusTag";
import type { AccountHealthContext } from "../remote-control/accountHealth";
import { HubAmbiguousHint, HubBindingRow } from "./ConnectHubBindingRow";
import {
  HubChannelIdentityRow,
  HubForgeIdentityRow,
  HubPluginIdentityRow,
} from "./ConnectHubIdentityRows";
import {
  catalogKinds,
  channelAccounts,
  channelKindOf,
  channelOffered,
  channelRoleKey,
  HUB_I18N_NAMESPACES,
  platformNameKey,
  platformNoteKey,
  platformStanding,
  PLUGIN_CREDENTIAL_SOURCE,
  visibleBindings,
} from "./connectHubModel";
import { HubButton, HubPlatformIcon, HubStateLine } from "./ConnectHubParts";
import { useHubList } from "./useHubList";
import { openConnectWizard } from "./wizard/connectWizardStore";

/** 飞书卡上单列一行：「以用户身份」收发尚未排期，现在明说暂不支持。 */
const AS_USER_PLATFORM = "lark";
const ADD_ICON_SIZE = 14;

export function ConnectHubPlatformCard({
  view,
  accounts,
  healthContext,
  onChanged,
}: {
  view: ConnectPlatformView;
  /** 远端控制里的全部渠道账号（含停用的）。 */
  accounts: readonly ConnectorAccountConfig[];
  healthContext: AccountHealthContext | null;
  /** 这张卡上的东西变了（加了账号）：重读总览。 */
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation(HUB_I18N_NAMESPACES);
  const standing = platformStanding(view);
  const channelKind = channelKindOf(view.platform);
  const channels = channelAccounts(view.platform, accounts);
  const hasIdentity = view.identities.length + channels.length > 0;
  const bindings = visibleBindings(view, hasIdentity);
  const catalog = catalogKinds(view);
  const list = useHubList();
  const kindNames = (kinds: readonly string[]) =>
    list(kinds.map((kind) => t(`connectHub.capability.${kind}`)));
  const roleKey = channelRoleKey(view.platform);
  const noteKey = standing === "ready" ? platformNoteKey(view.platform) : null;
  const openWizard = () =>
    openConnectWizard({ platform: view.platform, returnTo: () => void onChanged() });

  const add =
    standing !== "ready" ? null : view.category === "forge" ? (
      <HubButton testId="connect-hub-add" onClick={openWizard}>
        <Plus size={ADD_ICON_SIZE} aria-hidden="true" /> {t("connectHub.action.addAccount")}
      </HubButton>
    ) : view.category === "tracker" ? (
      !hasIdentity ? (
        <HubButton testId="connect-hub-add" onClick={openWizard}>
          {t("connectHub.action.connect")}
        </HubButton>
      ) : null
    ) : channelKind && channelOffered(channelKind) ? (
      <HubButton testId="connect-hub-add" onClick={openWizard}>
        <Plus size={ADD_ICON_SIZE} aria-hidden="true" /> {t("connectHub.action.add")}
      </HubButton>
    ) : null;

  return (
    <div
      data-testid="connect-hub-platform"
      data-platform={view.platform}
      data-standing={standing}
      className="space-y-3 px-4 py-3.5"
    >
      <div className="flex items-center gap-2">
        <span className="flex shrink-0 items-center text-fg-muted">
          <HubPlatformIcon platform={view.platform} category={view.category} />
        </span>
        <span className="text-body font-medium text-fg">{t(platformNameKey(view.platform))}</span>
        {view.selfHosted ? (
          <span className="text-micro text-fg-subtle">
            {t("connectHub.platformNote.selfHosted")}
          </span>
        ) : null}
        {standing === "unsupported" ? (
          <StatusTag tone="off">{t("connectHub.standing.unsupported")}</StatusTag>
        ) : standing === "unavailable" ? (
          <StatusTag tone="off" title={t("connectHub.standing.unavailableHint")}>
            {t("connectHub.standing.unavailable")}
          </StatusTag>
        ) : view.readFailed ? (
          <StatusTag tone="bad" title={t("connectHub.standing.readFailedHint")}>
            {t("connectHub.standing.readFailed")}
          </StatusTag>
        ) : !hasIdentity ? (
          <StatusTag tone="off">{t("connectHub.standing.notConnected")}</StatusTag>
        ) : null}
        <span className="flex-1" />
        {add}
      </div>

      {/* 正文缩进到平台名下方（图标宽度 + 间距）；什么都没有时不占高度。 */}
      <div className="space-y-3 pl-6 empty:hidden">
        {view.identities.map((identity) =>
          identity.source === PLUGIN_CREDENTIAL_SOURCE ? (
            <HubPluginIdentityRow key={identity.id} identity={identity} />
          ) : (
            <HubForgeIdentityRow key={identity.id} identity={identity} />
          ),
        )}
        {channels.map((account) => (
          <HubChannelIdentityRow
            key={account.account_id}
            account={account}
            context={healthContext}
            role={roleKey ? t(roleKey) : null}
          />
        ))}

        {standing === "unsupported" ? (
          // 整卡已标「暂不支持」，这里只说明将来是做什么用的。
          <div className="text-caption text-fg-subtle">
            {t("connectHub.catalog.notYet", { list: kindNames(catalog.planned) })}
          </div>
        ) : null}
        {standing === "ready" && !hasIdentity && catalog.supported.length > 0 ? (
          <div className="text-caption text-fg-subtle">
            {t("connectHub.catalog.afterConnect", { list: kindNames(catalog.supported) })}
          </div>
        ) : null}
        {/* 有身份的代码托管 / 任务平台，暂不支持的能力已经写在各身份下面，这里不重复。 */}
        {standing === "ready" && catalog.planned.length > 0 && view.identities.length === 0 ? (
          <HubStateLine state="unsupported">{kindNames(catalog.planned)}</HubStateLine>
        ) : null}
        {view.platform === AS_USER_PLATFORM ? (
          <HubStateLine state="unsupported">{t("connectHub.lark.asUser")}</HubStateLine>
        ) : null}

        {bindings.map((binding) => (
          <HubBindingRow
            key={binding.usage}
            binding={binding}
            identities={view.identities}
            accounts={accounts}
          />
        ))}
        {bindings.some((binding) => binding.identityAmbiguous) ? <HubAmbiguousHint /> : null}
        {noteKey ? (
          <div data-testid="connect-hub-platform-note" className="text-caption text-fg-subtle">
            {t(noteKey)}
          </div>
        ) : null}
      </div>
    </div>
  );
}
