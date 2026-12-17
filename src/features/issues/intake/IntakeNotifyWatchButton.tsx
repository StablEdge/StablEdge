/**
 * 外部单详情里的「提醒此人 / 不再提醒」（Q332，用户定 Q4=A：只在这里加人、也在这里移除）。
 * 只管提醒，不改准入与权限；发起人的数字 id 由宿主从记录里取，前端只传这条单的 id。
 * 折叠的（不在名单）显示「提醒此人」，不折叠的（已在名单）显示「不再提醒」。成员的单不显示。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { IntakeItem } from "../../../generated/commands";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { ISSUE_I18N_NS } from "../constants";
import { issueErrorDetail, issueErrorKey } from "../issueLogic";
import { isExternalActor } from "./actorTrust";
import { useIntakeStore } from "./intakeStore";
import { isNotifyQuiet } from "./notifyQuiet";

export const NOTIFY_WATCH_ADD_KEY = "issues.intake.notifyWatch.add";
export const NOTIFY_WATCH_REMOVE_KEY = "issues.intake.notifyWatch.remove";
export const NOTIFY_WATCH_HINT_KEY = "issues.intake.notifyWatch.hint";

export function IntakeNotifyWatchButton({ item }: { item: IntakeItem }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (item.agent || !isExternalActor(item)) return null;
  const watch = isNotifyQuiet(item);
  const onClick = async () => {
    setBusy(true);
    setError(null);
    try {
      await useIntakeStore.getState().setNotifyWatch(item.id, watch);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid="intake-notify-watch">
      <button
        type="button"
        disabled={busy}
        title={t(NOTIFY_WATCH_HINT_KEY)}
        data-watch={watch ? "add" : "remove"}
        onClick={() => void onClick()}
        className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
      >
        {t(watch ? NOTIFY_WATCH_ADD_KEY : NOTIFY_WATCH_REMOVE_KEY)}
      </button>
      {error !== null && (
        <span role="alert" className="text-caption text-danger">
          {t(issueErrorKey(error), { detail: issueErrorDetail(error) })}
        </span>
      )}
    </span>
  );
}
