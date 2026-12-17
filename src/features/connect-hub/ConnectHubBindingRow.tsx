/**
 * 平台卡里的用途：一行一个，「任务同步 → owner/repo · 使用 alice」，右侧跳到设置它的页面。
 *
 * 有多个候选账号、用户又没选定时（`identityAmbiguous`），现在用的是登记顺序第一个，
 * 重新登录后可能换人——整张卡提示一次，请用户去选定一个（几个用途共用同一个选择）。
 */
import { useTranslation } from "react-i18next";
import type {
  ConnectBinding,
  ConnectBindingUsage,
  ConnectIdentity,
  ConnectorAccountConfig,
} from "../../generated/commands";
import { StatusTag } from "../../shared/ui/StatusTag";
import { bindingUser, HUB_I18N_NAMESPACES, targetsSummary } from "./connectHubModel";
import { bindingSettingsTab, openSettingsTab } from "./connectHubNav";
import { HubButton } from "./ConnectHubParts";
import { useHubList } from "./useHubList";

/** 选定任务侧 GitHub 账号的地方（接单设置里只存一份，任务同步共用）。 */
const ACCOUNT_CHOICE_USAGE: ConnectBindingUsage = "issue_intake";

export function HubBindingRow({
  binding,
  identities,
  accounts,
}: {
  binding: ConnectBinding;
  identities: readonly ConnectIdentity[];
  accounts: readonly ConnectorAccountConfig[];
}) {
  const { t } = useTranslation(HUB_I18N_NAMESPACES);
  const tab = bindingSettingsTab(binding.usage);
  const configured = binding.targets.length > 0;
  const { shown, more } = targetsSummary(binding.targets);
  const user = bindingUser(binding, identities, accounts);
  const list = useHubList();

  const targetText = configured
    ? list(shown) + (more > 0 ? t("connectHub.binding.more", { n: more }) : "")
    : t("connectHub.binding.noTarget");
  const userText =
    user.kind === "named"
      ? t("connectHub.binding.user", { name: user.name })
      : configured || binding.enabled
        ? t("connectHub.binding.noUser")
        : null;

  return (
    <div
      data-testid="connect-hub-binding"
      data-usage={binding.usage}
      className="flex items-center gap-2 text-caption text-fg-muted"
    >
      <span className="shrink-0 text-fg-secondary">{t(`connectHub.usage.${binding.usage}`)}</span>
      <span aria-hidden="true">→</span>
      <span
        className="min-w-0 truncate"
        title={configured ? binding.targets.join("\n") : undefined}
      >
        {targetText}
        {userText ? ` · ${userText}` : null}
      </span>
      {configured && !binding.enabled ? (
        <StatusTag tone="off">{t("connectHub.binding.disabled")}</StatusTag>
      ) : null}
      <span className="flex-1" />
      {tab ? (
        <HubButton link testId="connect-hub-binding-open" onClick={() => openSettingsTab(tab)}>
          {t("connectHub.action.settings")}
        </HubButton>
      ) : null}
    </div>
  );
}

/** 「有多个账号、还没选定」的提示，一张卡一次。 */
export function HubAmbiguousHint() {
  const { t } = useTranslation(HUB_I18N_NAMESPACES);
  const choiceTab = bindingSettingsTab(ACCOUNT_CHOICE_USAGE);
  return (
    <div
      data-testid="connect-hub-binding-ambiguous"
      className="flex items-center gap-2 text-caption text-warning"
    >
      <span className="min-w-0">{t("connectHub.binding.ambiguous")}</span>
      {choiceTab ? (
        <HubButton
          link
          testId="connect-hub-binding-choose"
          onClick={() => openSettingsTab(choiceTab)}
        >
          {t("connectHub.binding.choose")}
        </HubButton>
      ) : null}
    </div>
  );
}
