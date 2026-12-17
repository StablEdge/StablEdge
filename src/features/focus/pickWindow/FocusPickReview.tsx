import { Crop, Monitor } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { hasRegions, type FocusRegions } from "../focusRegions";
import type { FocusCandidate } from "../focusTargets";
import { pickedLabel } from "./pickWindowModel";

/** 选好之后的一步：逐个目标设屏蔽与裁切，再交给终端版。 */
export function FocusPickReview({
  targets,
  regions,
  submitting,
  failed,
  onEditRegions,
  onBack,
  onConfirm,
}: {
  targets: FocusCandidate[];
  regions: Record<string, FocusRegions>;
  submitting: boolean;
  failed: boolean;
  onEditRegions: (target: FocusCandidate) => void;
  onBack: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation("chat");
  return (
    <AppModal variant="workspace" onClose={onBack}>
      <AppModalHeader
        title={t("focus.pickWindow.reviewTitle")}
        icon={<Monitor size={16} className="text-brand-500" />}
        closeLabel={t("focus.pickWindow.back")}
      />
      <AppModalBody className="flex flex-col gap-3">
        <p className="text-caption text-fg-subtle">{t("focus.pickWindow.hint")}</p>
        <ul className="flex flex-col gap-2">
          {targets.map((target) => {
            const label = pickedLabel(target, t);
            const regionsSet = hasRegions(regions[target.key]);
            return (
              <li
                key={target.key}
                className="flex items-center gap-3 rounded-lg border border-line px-3 py-2"
              >
                <span className="min-w-0 flex-1 truncate text-body text-fg" title={label}>
                  {label}
                </span>
                {regionsSet && (
                  <span className="flex shrink-0 items-center gap-1 text-caption text-brand-500">
                    <Crop size={12} aria-hidden />
                    {t("focus.bar.regionsSet")}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => onEditRegions(target)}
                  className="shrink-0 rounded-lg px-3 py-1.5 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                >
                  {t("focus.bar.editRegions")}
                </button>
              </li>
            );
          })}
        </ul>
        {failed && (
          <p role="alert" className="text-caption text-danger">
            {t("focus.pickWindow.failed")}
          </p>
        )}
      </AppModalBody>
      <AppModalFooter align="between">
        <button
          type="button"
          onClick={onBack}
          className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
        >
          {t("focus.pickWindow.back")}
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={submitting}
          className="rounded-lg bg-brand-500 px-4 py-2 text-body text-on-accent transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {t("focus.picker.confirm", { count: targets.length })}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
