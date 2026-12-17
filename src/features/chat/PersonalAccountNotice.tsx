/**
 * 个人账号（Q-305）发不了对话时输入框上方的固定提示（对齐稿 §6、§7）：
 * - 个人对话还没放开：一句说明，账户功能照常用，不给重试；
 * - 权益里带未实名 / 余额不足：发之前就提示，带「去网页完成实名」/「去充值」，
 *   「我已实名 / 我已充值，重试」先刷新一次权益（DAB 会绕过缓存现查）。按后台方式刷：
 *   前台刷会先清掉 `lastErrorCode`，提示会闪成「额度用尽」；
 * - 没有可用模型、账号不可用：一句说明。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RotateCcw } from "../../shared/ui/icons";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { useEnterpriseEntitlementStore } from "../../stores/enterpriseEntitlementStore";
// 余额、实名走形态登记点（同错误条）：Me 档换成空实现，不把钱包和下单接口打进包。
import { TEAM_BILLING } from "../../flavor/teamBilling";
import type { ComposerBlockReason } from "./composerBlockReason";

const { BalanceInsufficientNotice, RealNameWebButton } = TEAM_BILLING;

export const PERSONAL_NOTICE_REASONS = [
  "personal_chat_not_enabled",
  "real_name_required",
  "personal_balance_insufficient",
  "no_available_models",
  "user_not_usable",
] as const;
export type PersonalNoticeReason = (typeof PERSONAL_NOTICE_REASONS)[number];

export function isPersonalNoticeReason(
  reason: ComposerBlockReason,
): reason is PersonalNoticeReason {
  return (PERSONAL_NOTICE_REASONS as readonly string[]).includes(reason ?? "");
}

const TEXT_KEY: Record<PersonalNoticeReason, string> = {
  personal_chat_not_enabled: "composer.personalChatNotEnabled",
  real_name_required: "errors.codes.realNameRequired",
  personal_balance_insufficient: "errors.codes.personalBalanceInsufficient",
  no_available_models: "errors.codes.noAvailableModels",
  user_not_usable: "errors.codes.userNotUsable",
};

export const PERSONAL_NOTICE_TEST_ID = "personal-account-notice";

export function PersonalAccountNotice({ reason }: { reason: PersonalNoticeReason }) {
  const { t } = useTranslation("chat");
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    void useEnterpriseEntitlementStore
      .getState()
      .refresh({ background: true })
      .finally(() => setRefreshing(false));
  };
  const common = {
    role: "status",
    "data-testid": PERSONAL_NOTICE_TEST_ID,
    "data-reason": reason,
    className: "w-full text-body",
  } as const;

  if (reason === "personal_balance_insufficient") {
    return (
      <InlineAlert tone="danger" {...common}>
        <BalanceInsufficientNotice onRetry={refresh} retryDisabled={refreshing} />
      </InlineAlert>
    );
  }
  if (reason === "real_name_required") {
    return (
      <InlineAlert tone="warning" {...common}>
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="min-w-0">{t(TEXT_KEY[reason])}</span>
          <RealNameWebButton />
          <button
            type="button"
            className="inline-flex shrink-0 items-center gap-1 text-info hover:underline disabled:opacity-50"
            disabled={refreshing}
            onClick={refresh}
          >
            <RotateCcw size={14} aria-hidden />
            {t("errors.actions.retryAfterRealName")}
          </button>
        </span>
      </InlineAlert>
    );
  }
  return (
    <InlineAlert tone={reason === "personal_chat_not_enabled" ? "info" : "danger"} {...common}>
      {t(TEXT_KEY[reason])}
    </InlineAlert>
  );
}
