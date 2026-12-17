/**
 * 本地 CI 配置列表（方案 §4.0 / §5）：读**工作区里的文件**（离线可用），置顶在前；
 * 本地有未提交 / 未推送修改时标「本地已修改」（云端用的是远端版本）；静态检查问题点击跳到对应行。
 */
import { useEffect } from "react";
import { AlertTriangle, FileCode2, Pin, PinOff, Play } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { CicdWorkflow } from "../../generated/commands";
import { rootKey } from "../git-actions/gitActionsNotice";
import { joinRepoPath } from "./cicdLogic";
import { revealInEditor } from "./cicdNav";
import { useCicdStore } from "./cicdStore";

const ICON_BTN =
  "flex shrink-0 items-center rounded p-0.5 text-fg-muted enabled:hover:bg-surface-hover enabled:hover:text-fg disabled:opacity-40";

interface Props {
  root: string;
  branch: string | null;
  canWrite: boolean;
  onClose: () => void;
}

export function CicdWorkflowList({ root, branch, canWrite, onClose }: Props) {
  const { t } = useTranslation("workspace");
  const list = useCicdStore((s) => s.workflows[rootKey(root)]);
  const error = useCicdStore((s) => s.workflowErrors[rootKey(root)]);

  useEffect(() => {
    void useCicdStore.getState().loadWorkflows(root);
  }, [root]);

  if (error) {
    return (
      <p className="text-caption text-danger" title={error.detail}>
        {t(error.key, error.params)}
      </p>
    );
  }
  if (!list) return <p className="text-caption text-fg-muted">{t("cicd.popover.loading")}</p>;
  if (list.length === 0) {
    return <p className="text-caption text-fg-muted">{t("cicd.popover.noWorkflows")}</p>;
  }

  const reveal = (workflow: CicdWorkflow, line: number | null) => {
    revealInEditor(joinRepoPath(root, workflow.path), line ?? 1);
    onClose();
  };

  return (
    <ul className="space-y-1">
      {list.map((workflow) => (
        <li key={workflow.id} data-testid="cicd-workflow-row" className="rounded px-1 py-0.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              title={workflow.path}
              onClick={() => reveal(workflow, null)}
              className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left hover:text-fg"
            >
              <FileCode2 size={13} aria-hidden="true" className="shrink-0 text-fg-muted" />
              <span className="min-w-0 truncate">{workflow.alias ?? workflow.name}</span>
              {workflow.locallyModified ? (
                <span
                  data-testid="cicd-workflow-modified"
                  className="shrink-0 rounded bg-warning/10 px-1 text-caption text-warning"
                  title={t("cicd.workflow.locallyModifiedTitle")}
                >
                  {t("cicd.workflow.locallyModified")}
                </span>
              ) : null}
              {workflow.costly ? (
                <span
                  className="shrink-0 text-caption text-fg-muted"
                  title={t("cicd.workflow.costlyTitle")}
                >
                  {t("cicd.workflow.costly")}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              className={ICON_BTN}
              title={t(workflow.pinned ? "cicd.workflow.unpin" : "cicd.workflow.pin")}
              aria-label={t(workflow.pinned ? "cicd.workflow.unpin" : "cicd.workflow.pin")}
              onClick={() =>
                void useCicdStore.getState().pinWorkflow(root, workflow.id, !workflow.pinned)
              }
            >
              {workflow.pinned ? <PinOff size={12} /> : <Pin size={12} />}
            </button>
            <button
              type="button"
              data-testid="cicd-workflow-run"
              className={ICON_BTN}
              disabled={!workflow.dispatchable || !canWrite || !branch}
              title={
                !canWrite
                  ? t("cicd.popover.readOnly")
                  : !workflow.dispatchable
                    ? t("cicd.workflow.notDispatchable")
                    : t("cicd.workflow.run")
              }
              aria-label={t("cicd.workflow.run")}
              onClick={() => {
                useCicdStore.getState().openRunDialog({ root, workflow, branch });
                onClose();
              }}
            >
              <Play size={12} />
            </button>
          </div>
          {workflow.lint.length > 0 ? (
            <ul className="mt-0.5 space-y-0.5 pl-5">
              {workflow.lint.map((issue, index) => (
                <li key={`${issue.kind}-${index}`}>
                  <button
                    type="button"
                    onClick={() => reveal(workflow, issue.line)}
                    title={issue.detail ?? undefined}
                    className={`flex items-center gap-1 text-left text-caption hover:underline ${
                      issue.level === "error" ? "text-danger" : "text-warning"
                    }`}
                  >
                    <AlertTriangle size={11} aria-hidden="true" className="shrink-0" />
                    <span>
                      {t(`cicd.lint.${issue.kind}`, { defaultValue: issue.detail ?? issue.kind })}
                      {issue.line !== null ? ` · L${issue.line}` : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
