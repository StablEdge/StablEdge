/**
 * 任务页「待接入」：顶上一行与统一列表组头同款的附件（ⓘ、非默认模式标签、显示全部、刷新）
 * 和出错提示，左列表右详情。
 *
 * 数据由 `useIssueHostEvents`（全局挂载）随 `ISSUE_INTAKE_CHANGED` 刷新；这里进页时补读一次。
 */
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ISSUE_I18N_NS, ISSUE_LIST_WIDTH_CLASS } from "../constants";
import { ISSUE_LIST_GROUP_HEAD_ACTIONS_CLASS } from "../list/constants";
import { IntakeGroupActions, IntakeGroupAside, IntakeGroupBar } from "../list/IntakeGroupBar";
import { IntakeDetail } from "./IntakeDetail";
import { IntakeList } from "./IntakeList";
import { useIntakeStore } from "./intakeStore";

export interface IntakePanelProps {
  onAccepted: (issueId: string) => void;
}

export function IntakePanel({ onAccepted }: IntakePanelProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const listing = useIntakeStore((state) => state.listing);
  const selectedId = useIntakeStore((state) => state.selectedId);
  const items = listing?.items ?? [];
  const selected = items.find((item) => item.id === selectedId) ?? null;

  useEffect(() => {
    void useIntakeStore.getState().refresh();
  }, []);

  const store = useIntakeStore.getState();

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="intake-panel">
      <div className="flex h-9 items-center gap-2 px-4 pt-3 text-caption">
        <IntakeGroupAside />
        <div className={ISSUE_LIST_GROUP_HEAD_ACTIONS_CLASS}>
          <IntakeGroupActions />
        </div>
      </div>
      <IntakeGroupBar />
      <div className="flex min-h-0 flex-1">
        <aside
          className={`${ISSUE_LIST_WIDTH_CLASS} shrink-0 overflow-y-auto border-r border-line p-2`}
        >
          <IntakeList items={items} selectedId={selectedId} onSelect={store.select} />
        </aside>
        <main className="min-w-0 flex-1 overflow-y-auto">
          {selected ? (
            <IntakeDetail key={selected.id} item={selected} onAccepted={onAccepted} />
          ) : (
            <p className="p-6 text-caption text-fg-muted">{t("issues.intake.pick")}</p>
          )}
        </main>
      </div>
    </div>
  );
}
