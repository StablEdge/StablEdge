/**
 * 任务步骤与日志片段（方案 §4.0「失败日志」/ §11.6 决策 8）：日志只取尾部、已脱敏；
 * 宿主把日志里的 `路径:行[:列]` 对齐到本地真实存在的文件，点击在编辑区打开并定位。
 * 失败任务可「让 Agent 修复」：把日志片段与相关文件交给对话。
 */
import { useEffect } from "react";
import { FileText, Loader2 } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { CicdJob, CicdRun } from "../../generated/commands";
import { AssistMenu } from "../git-actions/AssistMenu";
import type { AssistTarget } from "../git-actions/gitAssist";
import { STATE_ICON, stateIconClass } from "./cicdIcons";
import { joinRepoPath, logKey, STATE_TONE } from "./cicdLogic";
import { assistCiFailure, revealInEditor } from "./cicdNav";
import { useCicdStore } from "./cicdStore";

export function CicdJobLog({ root, run, job }: { root: string; run: CicdRun; job: CicdJob }) {
  const { t } = useTranslation("workspace");
  const key = logKey(root, run.id, job.id);
  const excerpt = useCicdStore((s) => s.logs[key]);
  const error = useCicdStore((s) => s.logErrors[key]);

  // 任务状态变化（运行中 → 结束）后重新取一次日志尾部。
  useEffect(() => {
    if (job.state === "queued" || job.state === "manual" || job.state === "skipped") return;
    void useCicdStore.getState().loadLog(root, run.id, job.id);
  }, [root, run.id, job.id, job.state]);

  const assist = (target: AssistTarget) => {
    const files = (excerpt?.fileRefs ?? []).map((ref) => joinRepoPath(root, ref.path));
    const extra = [run.name, job.name, run.commit, run.webUrl ?? job.webUrl].filter(
      (v): v is string => !!v,
    );
    assistCiFailure(
      root,
      { detail: excerpt?.text ?? null, files: [...new Set(files)], extra },
      target,
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="font-medium">{job.name}</span>
        {job.runnerLabels.length > 0 ? (
          <span className="text-caption text-fg-muted">{job.runnerLabels.join(", ")}</span>
        ) : null}
        <span className="flex-1" />
        {job.state === "failed" ? (
          <>
            <span className="text-caption text-fg-muted">{t("cicd.detail.assist")}</span>
            <AssistMenu compact testId="cicd-job-assist" onPick={assist} disabled={!excerpt} />
          </>
        ) : null}
      </div>
      {job.steps.length > 0 ? (
        <ol className="flex shrink-0 flex-wrap gap-x-3 gap-y-0.5 border-b border-line px-3 py-1.5 text-caption">
          {job.steps.map((step) => {
            const Icon = STATE_ICON[step.state];
            const current = excerpt?.step === step.name;
            return (
              <li
                key={step.number}
                className={`flex items-center gap-1 ${current ? "font-medium text-fg" : "text-fg-muted"}`}
              >
                <Icon
                  size={11}
                  aria-hidden="true"
                  className={`${STATE_TONE[step.state]} ${stateIconClass(step.state)}`}
                />
                {step.name}
              </li>
            );
          })}
        </ol>
      ) : null}
      {excerpt && excerpt.fileRefs.length > 0 ? (
        <ul
          data-testid="cicd-file-refs"
          className="flex shrink-0 flex-wrap gap-1 border-b border-line px-3 py-1.5"
        >
          {excerpt.fileRefs.map((ref) => (
            <li key={`${ref.path}:${ref.line}:${ref.column ?? ""}`}>
              <button
                type="button"
                data-testid="cicd-file-ref"
                onClick={() => revealInEditor(joinRepoPath(root, ref.path), ref.line)}
                className="flex items-center gap-1 rounded bg-surface-hover px-1.5 py-0.5 text-caption text-fg-secondary hover:text-fg"
              >
                <FileText size={11} aria-hidden="true" />
                {`${ref.path}:${ref.line}${ref.column !== null ? `:${ref.column}` : ""}`}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto bg-surface px-3 py-2">
        {error ? (
          <p className="text-caption text-danger" title={error.detail}>
            {t(error.key, error.params)}
          </p>
        ) : excerpt ? (
          <>
            {excerpt.truncated ? (
              <p className="mb-1 text-caption text-fg-muted">{t("cicd.detail.truncated")}</p>
            ) : null}
            <pre
              data-testid="cicd-log"
              className="whitespace-pre-wrap break-all font-mono text-caption text-fg-secondary"
            >
              {excerpt.text || t("cicd.detail.emptyLog")}
            </pre>
          </>
        ) : job.state === "queued" || job.state === "manual" || job.state === "skipped" ? (
          <p className="text-caption text-fg-muted">{t("cicd.detail.noLogYet")}</p>
        ) : (
          <Loader2
            size={14}
            className="animate-spin text-fg-muted"
            aria-label={t("cicd.popover.loading")}
          />
        )}
      </div>
    </div>
  );
}
