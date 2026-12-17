import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { IntakeSource } from "../../../../generated/commands";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import {
  INTAKE_FORGE_PROBLEM_CODES,
  INTAKE_PROBLEM_KEY_PREFIX,
  INTAKE_SETTINGS_I18N_NS,
  INTAKE_SETTINGS_I18N_PREFIX,
} from "../../../issues/intake/constants";
import { useIntakeStore } from "../../../issues/intake/intakeStore";
import { issueErrorDetail } from "../../../issues/issueLogic";
import { SettingsActionButton } from "../../ui/SettingsRows";
import { IntakeForgeHint } from "./IntakeForgeHint";

const P = INTAKE_SETTINGS_I18N_PREFIX;

/**
 * 「校验连接」按钮 + 结果：只显示成功与否、缺的权限与本人身份，从不回显凭据。
 * 校验用的是已保存的设置：表单有没保存的修改（`dirty`）时提示先保存再校验（Q300）。
 * 代码托管账号的具名问题（Q301）给出「去连接」入口；其余具名问题（飞书渠道等）逐条列出原因，
 * 没有文案的码显示码本身，不再只剩一句空白的「连接未通过：」。
 */
export function IssueIntakeCheck({
  source,
  disabled,
  dirty = false,
}: {
  source: IntakeSource;
  disabled: boolean;
  dirty?: boolean;
}) {
  const { t } = useTranslation(INTAKE_SETTINGS_I18N_NS);
  const result = useIntakeStore((state) => state.checks[source]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const problems = result?.problems ?? [];
  const otherProblems = problems.filter(
    (problem) => !INTAKE_FORGE_PROBLEM_CODES.includes(problem.code),
  );
  const failedText = () => {
    if (result?.message) return t(`${P}.checkFailed`, { detail: result.message });
    return problems.length > 0 ? t(`${P}.checkFailedBelow`) : t(`${P}.checkFailed`, { detail: "" });
  };

  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      await useIntakeStore.getState().check(source);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 px-4 py-3" data-testid={`intake-check-${source}`}>
      <SettingsActionButton inline disabled={disabled || busy} onClick={() => void check()}>
        {t(`${P}.check`)}
      </SettingsActionButton>
      {dirty && (
        <p className="text-caption text-fg-muted" data-testid={`intake-check-dirty-${source}`}>
          {t(`${P}.checkUsesSaved`)}
        </p>
      )}
      {error !== null && (
        <InlineAlert tone="danger" role="alert">
          {t(`${P}.checkError`, { detail: issueErrorDetail(error) })}
        </InlineAlert>
      )}
      {result && (
        <InlineAlert tone={result.ok ? "success" : "warning"} role="status">
          {result.ok ? t(`${P}.checkOk`, { identity: result.identity ?? "" }) : failedText()}
          {result.missingScopes.length > 0 && (
            <p>{t(`${P}.missingScopes`, { scopes: result.missingScopes.join(", ") })}</p>
          )}
          {otherProblems.length > 0 && (
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {otherProblems.map((problem, index) => (
                <li
                  key={`${problem.code}:${problem.target ?? ""}:${index}`}
                  data-testid={`intake-check-problem-${problem.code}`}
                >
                  {t(`${INTAKE_PROBLEM_KEY_PREFIX}${problem.code}`, {
                    target: problem.target ?? "",
                    defaultValue: problem.code,
                  })}
                </li>
              ))}
            </ul>
          )}
        </InlineAlert>
      )}
      {problems
        .filter((problem) => INTAKE_FORGE_PROBLEM_CODES.includes(problem.code))
        .map((problem) => (
          <IntakeForgeHint
            key={problem.code}
            messageKey={`${INTAKE_PROBLEM_KEY_PREFIX}${problem.code}`}
            testId={`intake-check-problem-${problem.code}`}
          />
        ))}
    </div>
  );
}
