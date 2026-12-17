import { ShieldCheck, ShieldOff } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { authManager } from "../../../../api/auth";
import { AllowlistPeople } from "../../../issues/allowlist/AllowlistPeople";
import { COLLEAGUE_ASSIGN_ENABLED } from "../../../issues/assignee/constants";
import { SettingsSection } from "../../ui/SettingsRows";
import { SettingsLearnMore } from "../../ui/SettingsLearnMore";
import {
  DISPATCH_RULES,
  DISPATCH_RULES_KEY,
  DISPATCH_RULE_ICON_SIZE,
  DISPATCH_RULE_ID,
  DISPATCH_RULE_TEST_ID,
} from "./dispatchRulesConstants";

/**
 * 设置 › Agent › 安全：别人派来的任务默认能不能运行命令（界面稿 v13）。四条规则都是固定的，
 * 这里只读展示，不放开关；能改的只有白名单里有谁，名单就放在「白名单中的同事」那一条下面。
 * 单条任务的调整在任务详情里。
 *
 * 个人账号没有同事，只显示「外部来源」那一条。企业登录态在渲染时取，不订阅：设置开着的时候
 * 登录或退出企业账号，要重新打开这一页才跟着变。
 */
export function DispatchRulesSection() {
  const { t } = useTranslation("settings");
  const withColleagues = COLLEAGUE_ASSIGN_ENABLED && Boolean(authManager.getEnterpriseToken());
  const rules = DISPATCH_RULES.filter((rule) => withColleagues || !rule.colleagueOnly);

  return (
    <SettingsSection title={t(DISPATCH_RULES_KEY.title)} description={t(DISPATCH_RULES_KEY.desc)}>
      {rules.map((rule) => (
        <div
          key={rule.id}
          className="flex items-start gap-4 px-4 py-3.5"
          data-testid={DISPATCH_RULE_TEST_ID}
          data-rule={rule.id}
          data-allowed={rule.allowed}
        >
          <div className="min-w-0 flex-1">
            <div className="text-body font-medium text-fg">{t(rule.titleKey)}</div>
            <p className="mt-0.5 text-caption text-fg-muted">
              {t(rule.descKey)}
              {rule.detailKey && (
                <SettingsLearnMore title={t(rule.titleKey)}>{t(rule.detailKey)}</SettingsLearnMore>
              )}
            </p>
            {rule.id === DISPATCH_RULE_ID.allowlist && <AllowlistPeople />}
          </div>
          <span className="inline-flex h-7 flex-none items-center gap-1.5 text-caption text-fg-muted">
            {rule.allowed ? (
              <ShieldCheck size={DISPATCH_RULE_ICON_SIZE} aria-hidden />
            ) : (
              <ShieldOff size={DISPATCH_RULE_ICON_SIZE} aria-hidden />
            )}
            {t(rule.allowed ? DISPATCH_RULES_KEY.allow : DISPATCH_RULES_KEY.deny)}
          </span>
        </div>
      ))}
    </SettingsSection>
  );
}
