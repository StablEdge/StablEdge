/**
 * 输入框占位文字（从 ChatComposer 抽出）：子代理 > 只读视图 > 构建 > 专注模式 > 通用。
 * 个人身份（Q-305 §5）和没有 UB 服务的形态（Me）没有同事，通用占位去掉「@ 联系同事」这一段。
 */
import { useTranslation } from "react-i18next";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import { PRINCIPAL_KIND } from "../../stores/authPrincipal";
import { useAuthStore } from "../../stores/authStore";

export const COMPOSER_PLACEHOLDER_KEY = {
  GENERAL: "composer.placeholder.general",
  PERSONAL: "composer.placeholder.personal",
  BUILDER: "composer.placeholder.builder",
  SUBAGENT_READ_ONLY: "composer.placeholder.subagentReadOnly",
} as const;

export interface ComposerPlaceholderOptions {
  subagentPlaceholder?: string | null;
  readOnly: boolean;
  variant: "general" | "builder";
  focusPlaceholder?: string | null;
}

export function useComposerPlaceholder({
  subagentPlaceholder,
  readOnly,
  variant,
  focusPlaceholder,
}: ComposerPlaceholderOptions): string {
  const { t } = useTranslation("chat");
  const personal = useAuthStore(
    (s) => !BUILD_CAPS.UB_SERVICES || s.principalKind === PRINCIPAL_KIND.PERSONAL,
  );
  if (subagentPlaceholder) return subagentPlaceholder;
  if (readOnly) return t(COMPOSER_PLACEHOLDER_KEY.SUBAGENT_READ_ONLY);
  if (variant === "builder") return t(COMPOSER_PLACEHOLDER_KEY.BUILDER);
  return (
    focusPlaceholder ??
    t(personal ? COMPOSER_PLACEHOLDER_KEY.PERSONAL : COMPOSER_PLACEHOLDER_KEY.GENERAL)
  );
}
