import { useTranslation } from "react-i18next";
import type { AccessScope } from "../../../stores/configStore";
import { Check } from "../../../shared/ui/icons";
import type { MeOnboardingModelSummary } from "../../../features/me-core/onboarding/MeOnboardingModelStep";

interface StepConfirmProps {
  kbPath: string;
  scope: AccessScope;
  /** Me 的「接入模型」一步的结果；团队版没有这一步，传 undefined 不显示这一行。 */
  modelSummary?: MeOnboardingModelSummary | null;
}

export function StepConfirm({ kbPath, scope, modelSummary }: StepConfirmProps) {
  const { t, i18n } = useTranslation("onboarding");

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3 mb-2">
        <Check size={20} className="text-brand-500" />
        <h2 className="text-subtitle font-medium text-fg">{t("confirm.title")}</h2>
      </div>
      <div className="space-y-3">
        <ConfirmRow label={t("confirm.kbPath")} value={kbPath} />
        <ConfirmRow
          label={t("confirm.accessScope")}
          value={scope === "restricted" ? t("confirm.restrictedValue") : t("confirm.fullValue")}
        />
        {modelSummary !== undefined && (
          <ConfirmRow
            label={t("confirm.model")}
            value={
              modelSummary?.names.length
                ? t("confirm.modelValue", {
                    names: new Intl.ListFormat(i18n.language).format(modelSummary.names),
                    count: modelSummary.modelCount,
                  })
                : t("confirm.modelNone")
            }
          />
        )}
      </div>
    </div>
  );
}

function ConfirmRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start gap-4 px-4 py-3 bg-surface-neutral rounded-xl">
      <span className="text-body font-medium text-fg-muted w-24 shrink-0">{label}</span>
      <span className="text-body text-fg break-all">{value}</span>
    </div>
  );
}
