/**
 * CI/CD 弹层（方案 §4.0 / §4.2 / §4.3）：项目对齐信息（平台、仓库、远端、账号）、
 * 本地 HEAD 的运行列表（点开为编辑区标签）、本地领先提示、本地 CI 配置列表与运行入口。
 * 还没连账号时只显示连接引导。
 */
import { useTranslation } from "react-i18next";
import type { CicdCommitStatus, CicdProject } from "../../generated/commands";
import type { MemberGitSnapshot } from "../../stores/gitStore";
import { CicdAccountPrompt } from "./CicdAccountPrompt";
import { openRunInEditor } from "./cicdNav";
import { CicdProjectPickers } from "./CicdProjectPickers";
import { CicdRunList } from "./CicdRunList";
import { CicdWorkflowList } from "./CicdWorkflowList";

const SECTION = "border-t border-line px-3 py-2";
const HEADING = "mb-1 text-caption font-medium text-fg-subtle";

interface Props {
  root: string;
  snapshot: MemberGitSnapshot;
  project: CicdProject;
  status: CicdCommitStatus | null;
  onClose: () => void;
}

export function CicdPopover({ root, snapshot, project, status, onClose }: Props) {
  const { t } = useTranslation("workspace");
  const ready = project.status === "ready";
  const ahead = snapshot.tracking?.upstream ? snapshot.tracking.ahead : 0;
  const unpublished = !snapshot.tracking?.upstream;

  return (
    <div data-testid="cicd-popover" className="flex flex-col">
      <div className="px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="font-medium">{t("cicd.popover.title")}</span>
          <span
            className="min-w-0 truncate text-caption text-fg-muted"
            title={project.repoPath ?? ""}
          >
            {[project.platform, project.repoPath].filter(Boolean).join(" · ")}
          </span>
        </div>
        <CicdProjectPickers root={root} project={project} />
      </div>
      {project.status === "account_required" ? (
        <div className={SECTION}>
          <CicdAccountPrompt root={root} project={project} onNavigate={onClose} />
        </div>
      ) : null}
      {ready ? (
        <>
          <div className={SECTION}>
            <div className={HEADING}>
              {t("cicd.popover.headRuns", { commit: snapshot.headShort ?? "" })}
            </div>
            {unpublished ? (
              <p className="text-caption text-warning">{t("cicd.popover.unpublished")}</p>
            ) : ahead > 0 ? (
              <p className="text-caption text-warning">
                {t("cicd.popover.ahead", { count: ahead })}
              </p>
            ) : null}
            <CicdRunList
              root={root}
              runs={status?.runs ?? []}
              emptyText={t("cicd.popover.noRuns")}
              onOpen={(run) => {
                openRunInEditor(root, run);
                onClose();
              }}
              onAssisted={onClose}
            />
          </div>
          <div className={SECTION}>
            <div className={HEADING}>{t("cicd.popover.workflows")}</div>
            <CicdWorkflowList
              root={root}
              branch={snapshot.branch}
              canWrite={project.canWrite}
              onClose={onClose}
            />
          </div>
        </>
      ) : null}
    </div>
  );
}
