import { useTranslation } from "react-i18next";
import { Switch } from "../../shared/ui/Switch";

interface SkillInstallBundleOptionProps {
  enabled: boolean;
  name: string;
  onEnabledChange: (enabled: boolean) => void;
  onNameChange: (name: string) => void;
}

/** 「作为合集安装」开关与合集名（契约 §3 #2）。 */
export function SkillInstallBundleOption({
  enabled,
  name,
  onEnabledChange,
  onNameChange,
}: SkillInstallBundleOptionProps) {
  const { t } = useTranslation("skills");
  return (
    <div className="space-y-2 rounded-lg bg-surface-active p-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-body font-medium text-fg">{t("install.asBundle")}</span>
        <Switch
          checked={enabled}
          onChange={onEnabledChange}
          ariaLabel={t("install.asBundle")}
          size="sm"
        />
      </div>
      {enabled && (
        <input
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
          aria-label={t("install.bundleName")}
          placeholder={t("install.bundleName")}
          className="w-full rounded-lg bg-surface px-3 py-2 text-body text-fg outline-none focus:bg-surface-hover"
        />
      )}
      <p className="text-caption text-fg-muted">{t("install.bundleHint")}</p>
    </div>
  );
}
