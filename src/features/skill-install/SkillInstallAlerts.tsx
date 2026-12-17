import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, RotateCcw } from "../../shared/ui/icons";
import type { SkillInstallStructuredError } from "../../platform/skillInstall";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { SKILL_INSTALL_SYMLINK_REJECTED } from "./skillInstallConstants";

interface SkillInstallCompleteAlertProps {
  installedNames: string[];
  onAgain: () => void;
}

export function SkillInstallCompleteAlert({
  installedNames,
  onAgain,
}: SkillInstallCompleteAlertProps) {
  const { t } = useTranslation("skills");
  return (
    <InlineAlert
      tone="success"
      role="status"
      icon={<CheckCircle2 size={20} />}
      className="rounded-xl p-4"
      actions={
        <button
          type="button"
          onClick={onAgain}
          className="rounded-md p-1"
          title={t("install.again")}
        >
          <RotateCcw size={16} />
        </button>
      }
    >
      <div>
        <p className="text-body font-medium">{t("install.complete")}</p>
        <p className="mt-1 text-caption">{installedNames.join(", ")}</p>
      </div>
    </InlineAlert>
  );
}

interface SkillInstallErrorAlertProps {
  error: SkillInstallStructuredError;
}

export function SkillInstallErrorAlert({ error }: SkillInstallErrorAlertProps) {
  const { t } = useTranslation("skills");
  return (
    <InlineAlert
      tone="danger"
      role="alert"
      icon={<AlertTriangle size={16} />}
      className="rounded-xl p-3"
    >
      <div className="text-body font-medium">{error.code}</div>
      <p className="mt-1 text-caption">{error.message}</p>
      {/* #13 软链接不放宽，只提示去选主副本目录。 */}
      {error.code === SKILL_INSTALL_SYMLINK_REJECTED && (
        <p className="mt-1 text-caption">{t("install.symlinkHint")}</p>
      )}
      <p className="mt-1 text-caption opacity-80">
        {t(error.retryable ? "install.errorRetryable" : "install.errorNotRetryable")}
      </p>
    </InlineAlert>
  );
}
