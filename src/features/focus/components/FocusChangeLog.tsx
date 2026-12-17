import { Activity } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { changedPercent } from "../focusTargets";
import type { FocusSession } from "../focusStore";
import { useCandidateLabel } from "../useCandidateLabel";

/** 专注中的画面变化记录，新的在上。 */
export function FocusChangeLog({ session }: { session: FocusSession }) {
  const { t, i18n } = useTranslation("chat");
  const labelOf = useCandidateLabel();
  const watchById = new Map(session.watches.map((w) => [w.watchId, w]));

  if (session.changes.length === 0) {
    return <p className="py-2 text-center text-caption text-fg-subtle">{t("focus.log.empty")}</p>;
  }
  return (
    <ul className="max-h-40 divide-y divide-line overflow-y-auto">
      {session.changes.map((change) => {
        const watch = watchById.get(change.watchId);
        return (
          <li key={change.id} className="flex items-center gap-2 py-1 text-caption">
            <span className="shrink-0 tabular-nums text-fg-subtle">
              {new Date(change.at).toLocaleTimeString(i18n.language)}
            </span>
            <span className="min-w-0 max-w-[35%] shrink-0 truncate text-fg">
              {watch ? labelOf(watch.candidate) : ""}
            </span>
            <span className="min-w-0 flex-1 truncate text-fg-secondary">
              {t("focus.change.summary", {
                percent: changedPercent(change.changedCells, change.totalCells),
                width: change.region.width,
                height: change.region.height,
              })}
            </span>
            {change.forced && (
              <span className="flex shrink-0 items-center gap-1 text-warning">
                <Activity size={11} />
                {t("focus.change.forced")}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
