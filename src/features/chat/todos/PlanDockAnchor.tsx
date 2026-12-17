import { useTranslation } from "react-i18next";
import { ClipboardList } from "../../../shared/ui/icons";
import type { StoredPlan } from "../../../entities/chat/types";
import { usePlanDockStore } from "./planDockStore";

/** 执行中的计划已停靠到输入框上方时，正文原位只留这一行；点击展开停靠卡片里的计划。 */
export function PlanDockAnchor({ plan }: { plan: StoredPlan }) {
  const { t } = useTranslation("chat");
  const setExpanded = usePlanDockStore((s) => s.setExpanded);
  return (
    <button
      type="button"
      data-testid="plan-dock-anchor"
      onClick={() => setExpanded(plan.plan_id, true)}
      className="flex w-full min-w-0 items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-left text-caption text-fg-muted transition-colors hover:bg-surface-hover"
    >
      <ClipboardList size={14} className="shrink-0 text-info" />
      <span className="min-w-0 truncate font-medium text-fg-secondary">{plan.title}</span>
      <span className="shrink-0">· {t("plan.dockedHint")}</span>
    </button>
  );
}
