/**
 * 一个平台的凭据输入：字段由宿主给（`credentialFields`），已保存的字段只显示「已保存」，
 * 留空提交即保持原值。提交后凭据直接交给宿主写入 Keyring，前端立即清空输入框，不保留、不回显。
 *
 * GitHub 不用这个表单：它只认代码托管账号，没有凭据字段（见 `IssueSyncGithubCredential`）。
 * 连接向导里填飞书项目凭据用的也是这个表单（`ConnectWizardTrackerStep`），不另画一套。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { IssueSyncPlatformInfo } from "../../../generated/commands";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { RingSpinner } from "../../../shared/ui/RingSpinner";
import { SETTINGS_PRIMARY_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { ISSUE_I18N_NS } from "../constants";
import { ISSUE_SYNC_I18N_PREFIX as P, ISSUE_SYNC_PLAIN_FIELDS } from "./constants";
import { syncErrorKey } from "./issueSyncLogic";
import { filledFields, useIssueSyncStore } from "./issueSyncStore";

function emptyFields(fields: readonly string[]): Record<string, string> {
  return Object.fromEntries(fields.map((field) => [field, ""]));
}

export function IssueSyncCredentialForm({
  info,
  onSaved,
}: {
  info: IssueSyncPlatformInfo;
  /** 宿主已存下这次提交的凭据（平台状态也已重读）。 */
  onSaved?: () => void;
}) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [values, setValues] = useState(() => emptyFields(info.credentialFields));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const canSubmit = !saving && Object.keys(filledFields(values)).length > 0;

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      await useIssueSyncStore.getState().saveCredentials(info.platform, values);
      onSaved?.();
    } catch (e: unknown) {
      setError(e);
    } finally {
      setValues(emptyFields(info.credentialFields));
      setSaving(false);
    }
  };

  return (
    <div data-testid={`issue-sync-credentials-${info.platform}`} className="space-y-2">
      {info.credentialFields.map((field) => {
        const stored = info.storedFields.includes(field);
        return (
          <label key={field} className="block space-y-1">
            <span className="text-caption text-fg-subtle">{t(`${P}.field.${field}`)}</span>
            <input
              data-testid={`issue-sync-field-${info.platform}-${field}`}
              type={ISSUE_SYNC_PLAIN_FIELDS.includes(field) ? "text" : "password"}
              autoComplete="new-password"
              value={values[field] ?? ""}
              placeholder={stored ? t(`${P}.field.storedPlaceholder`) : ""}
              onChange={(e) => setValues((prev) => ({ ...prev, [field]: e.target.value }))}
              className={FIELD_TEXT_INPUT_CLASS}
            />
            <span className="block text-caption text-fg-subtle">
              {t(`${P}.fieldHint.${info.platform}.${field}`)}
            </span>
          </label>
        );
      })}
      {error !== null ? <InlineAlert tone="danger">{t(syncErrorKey(error))}</InlineAlert> : null}
      <div className="flex items-center justify-end gap-3">
        <button
          type="button"
          data-testid={`issue-sync-credentials-save-${info.platform}`}
          disabled={!canSubmit}
          onClick={() => void submit()}
          className={SETTINGS_PRIMARY_BUTTON_CLASS}
        >
          {saving ? <RingSpinner size={12} /> : null}
          {t(`${P}.credentials.save`)}
        </button>
      </div>
    </div>
  );
}
