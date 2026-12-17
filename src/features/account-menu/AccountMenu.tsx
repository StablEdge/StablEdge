import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { buildAccountSummary } from "../../entities/auth";
import { formatNumber, getLocale } from "../../i18n";
import { BUILD_CAPS, DISPLAY_NAME } from "../../platform/buildFlavor";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";
import { SIDEBAR_GUTTER_CLASS } from "../../shared/ui/sidebarGutter";
import { useAuthStore } from "../../stores/authStore";
import { PRINCIPAL_KIND } from "../../stores/authPrincipal";
import { selfDisplayName } from "../../stores/authSelfNames";
import { useEnterpriseEntitlementStore } from "../../stores/enterpriseEntitlementStore";
import { TEAM_ACCOUNT_MENU } from "../../flavor/teamAccountMenu";
import { TEAM_QUOTA } from "../../flavor/teamQuota";
import { TEAM_AUTH_PAGES } from "../../flavor/teamAuthPages";
import {
  ACCOUNT_MENU_PANEL_MAX_HEIGHT,
  ACCOUNT_MENU_PANEL_WIDTH_CLASS,
  ACCOUNT_MENU_VIEWPORT_MARGIN_PX,
} from "./constants";
import { AccountMenuActions } from "./AccountMenuActions";
import { AccountMenuTrigger } from "./AccountMenuTrigger";
import { AccountPluginSlot } from "./AccountPluginSlot";
import { AccountSummarySection } from "./AccountSummarySection";
import { ScrollFadeArea } from "./ScrollFadeArea";

/** 面板限高覆盖 OverlayShell 默认的 maxHeight（见 ACCOUNT_MENU_PANEL_MAX_HEIGHT）。 */
const PANEL_STYLE = { maxHeight: ACCOUNT_MENU_PANEL_MAX_HEIGHT } as const;

export interface AccountMenuProps {
  sidebarOpen: boolean;
  onOpenSettings: () => void;
}

/**
 * 左侧栏底部账户菜单：额度 / 归属 / 宿主扩展槽 / 设置与退出。
 * 容器负责取数与开关；展示子组件只收 props。
 * 没有账号和 UB 服务的形态（StablEdge Me）只留扩展槽和「设置」，不显示额度、余额、充值和退出登录。
 */
export function AccountMenu({ sidebarOpen, onOpenSettings }: AccountMenuProps) {
  const { t } = useTranslation("shell");
  const [open, setOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const {
    BudgetExtensionDialogHost,
    BudgetExtensionLink,
    PersonalRechargeDialogHost,
    PersonalWalletSummary,
    RechargeBillSync,
  } = TEAM_ACCOUNT_MENU;
  const { QuotaRefreshButton } = TEAM_QUOTA;
  const openApplyDialog = TEAM_ACCOUNT_MENU.useOpenBudgetExtensionDialog();
  const openRechargeDialog = TEAM_ACCOUNT_MENU.useOpenRechargeDialog();
  const canApply = TEAM_ACCOUNT_MENU.useCanOfferBudgetExtension();

  const username = useAuthStore((s) => s.username);
  const profile = useAuthStore((s) => s.profile);
  const activeCompany = useAuthStore((s) => s.activeCompany);
  const personal = useAuthStore((s) => s.principalKind === PRINCIPAL_KIND.PERSONAL);
  const logout = useAuthStore((s) => s.logout);
  const noteInviteJoined = useAuthStore((s) => s.noteInviteJoined);
  const quota = useEnterpriseEntitlementStore((s) => s.quota);
  const quotaLoading = useEnterpriseEntitlementStore((s) => s.loadStatus === "loading");
  const departmentName = useEnterpriseEntitlementStore(
    (s) => s.ownershipDepartment?.departmentName,
  );

  // 没有账号登录的形态（Me）没有「用户」可显示：触发按钮写产品名，不带头像。
  const displayName = BUILD_CAPS.ACCOUNT_LOGIN
    ? selfDisplayName(profile, username) || t("profile.userFallback")
    : DISPLAY_NAME;

  const summary = useMemo(
    () =>
      buildAccountSummary({
        profile,
        username,
        companyName: activeCompany?.companyName,
        departmentName,
        quota,
        quotaLoading,
      }),
    [profile, username, activeCompany?.companyName, departmentName, quota, quotaLoading],
  );

  const summaryLabels = useMemo(
    () => ({
      quotaTitle: t("profile.quotaTitle"),
      quotaLoading: t("profile.quotaLoading"),
      quotaUnavailable: t("profile.quotaUnavailable"),
      quotaUnlimited: t("profile.quotaUnlimited"),
      quotaUnit: t("profile.quotaUnitYuan"),
      quotaMonthly: t("profile.quotaMonthly"),
      quotaPercent: t("profile.quotaPercent"),
      quotaTokens: t("profile.quotaTokens"),
      quotaNoModels: t("profile.quotaNoModels"),
      affiliationTitle: t("profile.affiliationTitle"),
      department: t("profile.department"),
    }),
    [t],
  );

  const close = () => setOpen(false);

  return (
    <div className={`shrink-0 overflow-visible py-2 ${SIDEBAR_GUTTER_CLASS}`}>
      <DropdownShell
        open={open}
        onOpenChange={setOpen}
        placement="top-start"
        offset={4}
        boundaryPadding={ACCOUNT_MENU_VIEWPORT_MARGIN_PX}
        role="menu"
        // 三段竖排：额度总览（固定）/ 明细与扩展项（可滚动）/ 设置与退出（固定）。
        className={`z-50 ${ACCOUNT_MENU_PANEL_WIDTH_CLASS} flex flex-col overflow-hidden rounded-lg border border-line bg-surface-overlay py-1 shadow-lg`}
        style={PANEL_STYLE}
        trigger={({ ref }) => (
          <AccountMenuTrigger
            ref={ref}
            sidebarOpen={sidebarOpen}
            open={open}
            displayName={displayName}
            avatarUrl={BUILD_CAPS.ACCOUNT_LOGIN ? profile.avatarUrl : ""}
            onToggle={() => setOpen((value) => !value)}
          />
        )}
      >
        {/* 没有 UB 服务的形态只留扩展槽；个人账号没有公司预算：额度块换成账户余额 +「充值」，归属写「个人账号」（Q-305）。 */}
        {!BUILD_CAPS.UB_SERVICES ? (
          <ScrollFadeArea className="min-h-0 flex-1" testId="account-menu-scroll">
            <AccountPluginSlot onItemSelect={close} />
          </ScrollFadeArea>
        ) : !personal ? (
          <AccountSummarySection
            quota={summary.quota}
            affiliation={summary.affiliation}
            labels={summaryLabels}
            formatTokens={(count) => formatNumber(count, getLocale())}
            quotaRefresh={<QuotaRefreshButton />}
            quotaApply={
              canApply ? (
                <BudgetExtensionLink
                  onClick={() => {
                    close();
                    openApplyDialog();
                  }}
                />
              ) : null
            }
          >
            <AccountPluginSlot onItemSelect={close} />
          </AccountSummarySection>
        ) : (
          <>
            <div className="shrink-0">
              <PersonalWalletSummary
                onRecharge={() => {
                  close();
                  openRechargeDialog();
                }}
              />
            </div>
            <ScrollFadeArea className="min-h-0 flex-1" testId="account-menu-scroll">
              <div className="px-3 pt-1 pb-2" data-testid="account-personal-affiliation">
                <div className="text-caption text-fg-muted">{t("profile.affiliationTitle")}</div>
                <div className="mt-0.5 text-body text-fg">{t("profile.personalAccount")}</div>
              </div>
              <TEAM_AUTH_PAGES.InviteJoinMenuItem
                onSelect={() => {
                  close();
                  setInviteOpen(true);
                }}
              />
              <AccountPluginSlot onItemSelect={close} />
            </ScrollFadeArea>
          </>
        )}
        <AccountMenuActions
          settingsLabel={t("profile.settings")}
          logoutLabel={t("profile.logout")}
          onSettings={() => {
            close();
            onOpenSettings();
          }}
          onLogout={
            BUILD_CAPS.ACCOUNT_LOGIN
              ? () => {
                  close();
                  void logout();
                }
              : undefined
          }
        />
      </DropdownShell>
      {BUILD_CAPS.UB_SERVICES && (
        <>
          <BudgetExtensionDialogHost />
          <PersonalRechargeDialogHost />
          {/* 个人身份才有充值账单（消息中心「通知」里的账单行）。 */}
          {personal ? <RechargeBillSync /> : null}
          {inviteOpen ? (
            <TEAM_AUTH_PAGES.InviteJoinDialog
              onClose={() => setInviteOpen(false)}
              onRelogin={() => {
                setInviteOpen(false);
                void logout().then(noteInviteJoined);
              }}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
