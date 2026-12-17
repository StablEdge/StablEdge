import { useTranslation } from "react-i18next";
import type { ForgeCliCheckIssue } from "../../../../generated/commands";

/** 各原因的文案 key（`settings` 命名空间）；每条都是完整的一句，含「暂时沿用上次读到的令牌」。 */
const CLI_CHECK_NOTE_KEYS: Record<ForgeCliCheckIssue, string> = {
  not_installed: "forge.cliCheck.not_installed",
  timeout: "forge.cliCheck.timeout",
  failed: "forge.cliCheck.failed",
};

export function forgeCliCheckNoteKey(issue: ForgeCliCheckIssue | null | undefined): string | null {
  return issue ? (CLI_CHECK_NOTE_KEYS[issue] ?? null) : null;
}

/**
 * 「跟随 GitHub CLI 登录」的账号核对不了 gh 的登录状态时的提示（Q-165）：账号行和总览的身份行共用。
 * 这时账号还在用上次读到的令牌，所以是提醒而不是报错；没有这个状态时不渲染。
 */
export function ForgeCliCheckNote({ issue }: { issue?: ForgeCliCheckIssue | null }) {
  const { t } = useTranslation("settings");
  const key = forgeCliCheckNoteKey(issue);
  if (!key) return null;
  return (
    <div
      data-testid="forge-cli-check-note"
      data-issue={issue}
      className="text-caption text-warning"
    >
      {t(key)}
    </div>
  );
}
