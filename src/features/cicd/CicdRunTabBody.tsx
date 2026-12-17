/**
 * 运行详情标签内容（方案 §4.4）：运行摘要与操作（取消 / 重跑失败任务 / 在平台打开）、
 * 任务与步骤、所选任务的日志片段（见 `CicdJobLog`）、产物下载与在文件夹中显示。
 *
 * 宿主跟踪器推送 `cicd_run_updated` 时，`cicdStore.applyUpdate` 会重拉已打开的详情。
 */
import { useEffect, useState } from "react";
import {
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
} from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { CicdArtifact, CicdJob } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { openExternal } from "../../platform/shell";
import type { CicdRunEditorTab } from "../../stores/editorTabs";
import { rootKey } from "../git-actions/gitActionsNotice";
import { CicdJobLog } from "./CicdJobLog";
import { STATE_ICON, stateIconClass } from "./cicdIcons";
import { formatBytes, isTerminal, runKey, STATE_TONE } from "./cicdLogic";
import { useCicdStore } from "./cicdStore";

const BTN =
  "flex items-center gap-1 rounded px-2 py-1 text-caption text-fg-secondary enabled:hover:bg-surface-hover enabled:hover:text-fg disabled:opacity-40";

function openWeb(url: string | null): void {
  if (url) openExternal(url).catch((e: unknown) => logger.warn("[cicd] 打开平台页面失败:", e));
}

export function CicdRunTabBody({ tab }: { tab: CicdRunEditorTab }) {
  const { t } = useTranslation("workspace");
  const { rootPath: root, runId } = tab;
  const key = runKey(root, runId);
  const detail = useCicdStore((s) => s.details[key]);
  const error = useCicdStore((s) => s.detailErrors[key]);
  const opNotice = useCicdStore((s) => s.opNotice);
  const canWrite = useCicdStore((s) => s.projects[rootKey(root)]?.canWrite ?? false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void useCicdStore.getState().loadDetail(root, runId);
  }, [root, runId]);

  // 默认选中第一个失败的任务（没有就第一个），方便直接看失败日志。
  const jobs = detail?.jobs ?? [];
  const selected =
    jobs.find((job) => job.id === jobId) ?? jobs.find((job) => job.state === "failed") ?? jobs[0];

  if (!detail) {
    return (
      <div className="flex h-full items-center justify-center text-caption text-fg-muted">
        {error ? (
          <span className="text-danger" title={error.detail}>
            {t(error.key, error.params)}
          </span>
        ) : (
          <Loader2 size={16} className="animate-spin" aria-label={t("cicd.popover.loading")} />
        )}
      </div>
    );
  }

  const { run } = detail;
  const RunIcon = STATE_ICON[run.state];
  const op = async (kind: "cancel" | "retry_failed" | "play_job", job: string | null = null) => {
    setBusy(true);
    await useCicdStore.getState().runOp(root, runId, kind, job);
    setBusy(false);
  };

  return (
    <div
      data-testid="cicd-run-tab"
      className="flex h-full min-h-0 flex-col overflow-hidden text-body"
    >
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <RunIcon
          size={16}
          aria-hidden="true"
          className={`${STATE_TONE[run.state]} ${stateIconClass(run.state)}`}
        />
        <span className="font-medium">{tab.title}</span>
        <span className={`text-caption ${STATE_TONE[run.state]}`}>
          {t(`cicd.state.${run.state}`)}
        </span>
        <span className="text-caption text-fg-muted">
          {[run.branch, run.commit.slice(0, 8), run.event].filter(Boolean).join(" · ")}
        </span>
        <span className="flex-1" />
        <button
          type="button"
          className={BTN}
          onClick={() => void useCicdStore.getState().loadDetail(root, runId)}
        >
          <RefreshCw size={12} aria-hidden="true" />
          {t("cicd.detail.refresh")}
        </button>
        {canWrite && !isTerminal(run.state) ? (
          <button
            type="button"
            data-testid="cicd-run-cancel"
            className={BTN}
            disabled={busy}
            onClick={() => void op("cancel")}
          >
            <Square size={12} aria-hidden="true" />
            {t("cicd.detail.cancel")}
          </button>
        ) : null}
        {canWrite && (run.state === "failed" || run.state === "canceled") ? (
          <button
            type="button"
            data-testid="cicd-run-retry"
            className={BTN}
            disabled={busy}
            onClick={() => void op("retry_failed")}
          >
            <RotateCcw size={12} aria-hidden="true" />
            {t("cicd.detail.retryFailed")}
          </button>
        ) : null}
        <button
          type="button"
          className={BTN}
          disabled={!run.webUrl}
          onClick={() => openWeb(run.webUrl)}
        >
          <ExternalLink size={12} aria-hidden="true" />
          {t("cicd.detail.openWeb")}
        </button>
      </header>
      {opNotice ? (
        <p className="shrink-0 px-3 py-1 text-caption text-danger" title={opNotice.detail}>
          {t(opNotice.key, opNotice.params)}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <aside className="w-64 shrink-0 overflow-y-auto border-r border-line p-2">
          <JobList
            jobs={jobs}
            selectedId={selected?.id ?? null}
            canPlay={canWrite && !busy}
            onSelect={setJobId}
            onPlay={(id) => void op("play_job", id)}
          />
          <Artifacts root={root} runId={runId} artifacts={detail.artifacts} />
        </aside>
        <section className="min-w-0 flex-1 overflow-hidden">
          {selected ? (
            <CicdJobLog root={root} run={run} job={selected} />
          ) : (
            <p className="p-3 text-caption text-fg-muted">{t("cicd.detail.noJobs")}</p>
          )}
        </section>
      </div>
    </div>
  );
}

function JobList(props: {
  jobs: CicdJob[];
  selectedId: string | null;
  canPlay: boolean;
  onSelect: (id: string) => void;
  onPlay: (id: string) => void;
}) {
  const { t } = useTranslation("workspace");
  return (
    <ul className="space-y-0.5">
      {props.jobs.map((job) => {
        const Icon = STATE_ICON[job.state];
        const active = job.id === props.selectedId;
        return (
          <li key={job.id} className="flex items-center gap-1">
            <button
              type="button"
              data-testid="cicd-job-row"
              onClick={() => props.onSelect(job.id)}
              className={`flex min-w-0 flex-1 items-center gap-1.5 rounded px-1.5 py-1 text-left ${
                active ? "bg-surface-hover text-fg" : "hover:bg-surface-hover"
              }`}
            >
              <Icon
                size={13}
                aria-hidden="true"
                className={`shrink-0 ${STATE_TONE[job.state]} ${stateIconClass(job.state)}`}
              />
              <span className="min-w-0 flex-1 truncate">{job.name}</span>
              {job.stage ? (
                <span className="shrink-0 text-caption text-fg-muted">{job.stage}</span>
              ) : null}
            </button>
            {job.playable ? (
              <button
                type="button"
                className={BTN}
                disabled={!props.canPlay}
                title={t("cicd.detail.playJob")}
                aria-label={t("cicd.detail.playJob")}
                onClick={() => props.onPlay(job.id)}
              >
                <Play size={12} />
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function Artifacts({
  root,
  runId,
  artifacts,
}: {
  root: string;
  runId: string;
  artifacts: CicdArtifact[];
}) {
  const { t } = useTranslation("workspace");
  const downloads = useCicdStore((s) => s.downloads);
  if (artifacts.length === 0) return null;
  return (
    <div className="mt-3 border-t border-line pt-2">
      <div className="mb-1 text-caption font-medium text-fg-subtle">
        {t("cicd.detail.artifacts")}
      </div>
      <ul className="space-y-1">
        {artifacts.map((artifact) => {
          const progress = downloads[artifact.id];
          const running = !!progress && !progress.done;
          const percent = progress?.totalBytes
            ? Math.round((progress.receivedBytes / progress.totalBytes) * 100)
            : null;
          return (
            <li key={artifact.id} data-testid="cicd-artifact-row" className="space-y-0.5">
              <div className="flex items-center gap-1">
                <span className="min-w-0 flex-1 truncate" title={artifact.name}>
                  {artifact.name}
                </span>
                <span className="shrink-0 text-caption text-fg-muted">
                  {formatBytes(artifact.sizeBytes)}
                </span>
                {progress?.path ? (
                  <button
                    type="button"
                    className={BTN}
                    title={t("cicd.detail.reveal")}
                    aria-label={t("cicd.detail.reveal")}
                    onClick={() =>
                      void invokeCmd(CMD.FS_REVEAL_IN_EXPLORER, {
                        path: progress.path ?? "",
                      }).catch((e: unknown) => logger.warn("[cicd] 打开产物目录失败:", e))
                    }
                  >
                    <FolderOpen size={12} />
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="cicd-artifact-download"
                    className={BTN}
                    disabled={artifact.expired || running}
                    title={t(artifact.expired ? "cicd.detail.expired" : "cicd.detail.download")}
                    aria-label={t("cicd.detail.download")}
                    onClick={() => void useCicdStore.getState().download(root, runId, artifact.id)}
                  >
                    {running ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Download size={12} />
                    )}
                  </button>
                )}
              </div>
              {running ? (
                <p className="text-caption text-fg-muted">
                  {percent !== null
                    ? t("cicd.detail.downloadPercent", { percent })
                    : formatBytes(progress.receivedBytes)}
                </p>
              ) : progress?.error ? (
                <p className="text-caption text-danger" title={progress.error.detail}>
                  {t(progress.error.key, progress.error.params)}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
