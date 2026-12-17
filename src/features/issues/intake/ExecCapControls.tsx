/**
 * 外部任务执行封顶（Q315）在接入卡片上的入口：
 *
 * - {@link IntakeAllowExecField}：接入卡片里「交给 Agent」时的复选框，默认不勾；勾上后接入请求带
 *   `allowExec: true`（宿主只认外部交接，其余传真值拒绝）。
 *
 * 任务详情里的那一行已改成下拉（详情稿 v13），在 `ExecCapRow.tsx` 的 `IssueExecCapRow`。
 */
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { ISSUE_I18N_NS } from "../constants";
import { EXEC_CAP_KEY, EXEC_CAP_TEST_ID } from "./execCapConstants";

export interface IntakeAllowExecFieldProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

export function IntakeAllowExecField({ checked, onChange }: IntakeAllowExecFieldProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <div className="space-y-1">
      <label className="flex items-center gap-2 text-caption text-fg">
        <input
          type="checkbox"
          data-testid={EXEC_CAP_TEST_ID.allowExec}
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
        {t(EXEC_CAP_KEY.allowExec)}
      </label>
      {checked && <InlineAlert tone="warning">{t(EXEC_CAP_KEY.risk)}</InlineAlert>}
    </div>
  );
}
