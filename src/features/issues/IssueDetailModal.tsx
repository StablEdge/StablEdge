/**
 * 任务详情弹窗（详情稿 v13）：标题后面是状态和来源；主体是 `IssueDetailPanel`（左边正文、
 * 时间线和步骤条，右边属性和操作）。标题栏的「变更历史」按钮已去掉（待办历史 F2，用户 11-22 定）。
 * 弹窗壳（标题区、↑ / ↓ 切换、Esc 关闭）与待接入共用 `list/DetailModalShell`。
 * 负责人、同步、回写这几样会调宿主或订阅宿主事件，由这里放进主体的右栏。
 */
import { useTranslation } from "react-i18next";
import type { IssueDetail } from "../../generated/commands";
import { DetailAssignee } from "./assignee/DetailAssignee";
import { isAssignedToMe } from "./colleague/kindGuards";
import { ISSUE_I18N_NS } from "./constants";
import { DETAIL_ROW_LABEL_CLASS } from "./detail/detailConstants";
import { DetailHeadline } from "./detail/DetailHeadline";
import { IssueDetailPanel } from "./IssueDetailPanel";
import { displayIssueTitle } from "./revokedTask";
import { DetailModalShell } from "./list/DetailModalShell";
import { SyncRouteDetailRow } from "./sync/SyncRouteDetailRow";
import { WritebackStatus } from "./writeback/WritebackStatus";

export interface IssueDetailModalProps {
  /** 当前打开的任务 id；详情还没读到时 `detail` 为 null。 */
  issueId: string;
  detail: IssueDetail | null;
  now: number;
  /** -1 上一条，1 下一条。 */
  onStep: (delta: number) => void;
  canPrev: boolean;
  canNext: boolean;
  onClose: () => void;
}

export function IssueDetailModal({
  issueId,
  detail,
  now,
  onStep,
  canPrev,
  canNext,
  onClose,
}: IssueDetailModalProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const loaded = detail !== null && detail.issue.id === issueId;

  return (
    <DetailModalShell
      kind="issue"
      title={loaded ? displayIssueTitle(detail.issue.title, t) : t("issues.detail.loading")}
      titleAside={loaded ? <DetailHeadline issue={detail.issue} now={now} /> : undefined}
      footerHint={false}
      nav={{ onStep, canPrev, canNext }}
      onClose={onClose}
    >
      {loaded ? (
        <IssueDetailPanel
          key={detail.issue.id}
          detail={detail}
          now={now}
          assignee={
            // 负责人：点开可改，交给 Agent 的入口在这里（同事派来的任务也有）。
            <div className="flex items-start gap-3">
              <span className={`${DETAIL_ROW_LABEL_CLASS} leading-7`}>
                {t("issues.field.assignee")}
              </span>
              <div className="min-w-0 flex-1">
                <DetailAssignee key={`assignee:${detail.issue.id}`} detail={detail} />
              </div>
            </div>
          }
          sync={
            // 同事派来的任务不显示「同步到」和回写：状态由后端同步给派发人，默认内置、不外发
            // （Q307、Q175-D9）。
            isAssignedToMe(detail.issue) ? undefined : (
              <>
                <SyncRouteDetailRow key={detail.issue.id} detail={detail} />
                <WritebackStatus issue={detail.issue} />
              </>
            )
          }
        />
      ) : (
        <p className="flex-1 p-6 text-caption text-fg-muted">{t("issues.detail.loading")}</p>
      )}
    </DetailModalShell>
  );
}
