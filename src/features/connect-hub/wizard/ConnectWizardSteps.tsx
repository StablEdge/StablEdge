/** 向导标题下的步骤条：走过的打勾，当前的高亮（与添加渠道向导同一画法）。 */
import { useTranslation } from "react-i18next";
import { Check } from "../../../shared/ui/icons";
import type { WizardStep } from "./connectWizardModel";

const STEP_CHECK_SIZE = 10;

export function ConnectWizardSteps({
  steps,
  current,
}: {
  steps: readonly WizardStep[];
  current: WizardStep;
}) {
  const { t } = useTranslation("settings");
  const currentIndex = steps.indexOf(current);
  return (
    <ol className="mt-2 flex items-center gap-2" aria-label={t("connectHub.wizard.progress")}>
      {steps.map((step, index) => {
        const active = index === currentIndex;
        const done = index < currentIndex;
        return (
          <li
            key={step}
            data-testid="connect-wizard-step"
            data-step={step}
            aria-current={active ? "step" : undefined}
            className={`flex items-center gap-1.5 text-caption ${
              active ? "font-medium text-fg" : done ? "text-fg-secondary" : "text-fg-subtle"
            }`}
          >
            {index > 0 && <span aria-hidden className="mr-0.5 h-px w-5 bg-chat-divider" />}
            <span
              className={`flex h-4 w-4 items-center justify-center rounded-full font-mono text-micro ${
                active ? "bg-brand text-on-accent" : "bg-chat-block"
              }`}
            >
              {done ? <Check size={STEP_CHECK_SIZE} /> : index + 1}
            </span>
            {t(`connectHub.wizard.step.${step}`)}
          </li>
        );
      })}
    </ol>
  );
}
