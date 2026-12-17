/**
 * 任务收件箱里的同步冲突提示：外部改了镜像字段（状态 / 标签），已按本机覆盖回去。
 * 本人点「知道了」后不再显示；外部的改动本身已交给准入流程，不在这里处理。
 * 「打开外部」只给网页地址（`isWebLink`）；StablEdge 平台的 `stabledge://todo/<uuid>` 等
 * 非网页链接系统打不开，不显示这个按钮，本机任务由同一行的「查看任务」打开。
 */
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { EVENT } from "../../../platform/events";
import { listenHostEvent } from "../../../platform/listen";
import { openExternal } from "../../../platform/shell";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { ISSUE_I18N_NS } from "../constants";
import { isWebLink } from "../intake/intakeLogic";
import { ISSUE_SYNC_I18N_PREFIX as P } from "./constants";
import { conflictDetailText } from "./issueSyncLogic";
import { useIssueSyncStore } from "./issueSyncStore";

const LINK_BTN = "rounded-md px-1.5 text-caption text-info transition-colors hover:bg-info-soft";

export function IssueSyncConflictList({ onOpenIssue }: { onOpenIssue: (id: string) => void }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const conflicts = useIssueSyncStore((s) => s.conflicts);

  useEffect(() => {
    void useIssueSyncStore.getState().refreshConflicts();
    const off = listenHostEvent(EVENT.HOST.ISSUE_SYNC_CHANGED, () => {
      void useIssueSyncStore.getState().refreshConflicts();
    });
    return () => {
      void off.then((unlisten) => unlisten());
    };
  }, []);

  if (conflicts.length === 0) return null;
  return (
    <div data-testid="issue-sync-conflicts" className="space-y-1 px-4 pt-3">
      {conflicts.map((conflict) => (
        <InlineAlert key={conflict.id} tone="warning">
          <span className="flex flex-wrap items-center gap-1">
            <span>
              {t(`${P}.conflict.title`, { platform: t(`${P}.platform.${conflict.platform}`) })}
            </span>
            <span className="text-fg-muted">{conflictDetailText(conflict.detail, t)}</span>
            {conflict.issueId ? (
              <button
                type="button"
                className={LINK_BTN}
                onClick={() => onOpenIssue(conflict.issueId)}
              >
                {t(`${P}.conflict.openIssue`)}
              </button>
            ) : null}
            {isWebLink(conflict.link) ? (
              <button
                type="button"
                className={LINK_BTN}
                onClick={() => void openExternal(conflict.link)}
              >
                {t(`${P}.conflict.openRemote`)}
              </button>
            ) : null}
            <button
              type="button"
              data-testid="issue-sync-conflict-dismiss"
              className={LINK_BTN}
              onClick={() => void useIssueSyncStore.getState().dismissConflict(conflict.id)}
            >
              {t(`${P}.conflict.dismiss`)}
            </button>
          </span>
        </InlineAlert>
      ))}
    </div>
  );
}
