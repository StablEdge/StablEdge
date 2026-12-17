import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArchiveRestore, Search } from "../../../../shared/ui/icons";
import type {
  RecoveryMergeCounter,
  RecoveryMergeOptions,
  RecoveryMergeReport,
  RecoverySession,
  RecoverySource,
} from "../../../../generated/commands";
import { captureAccountScopeToken } from "../../../../platform/accountScope";
import { CMD } from "../../../../platform/commands";
import { invokeCmd } from "../../../../platform/invoke";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { useChatStore } from "../../../../stores/chatStore";
import { useWorkspaceStore } from "../../../../stores/workspaceStore";
import { useTaskStore } from "../../../task/taskStore";
import { SettingsActionButton, SettingsControlRow, SettingsSection } from "../../ui/SettingsRows";
import { SettingsLearnMore } from "../../ui/SettingsLearnMore";
import { DataRecoveryApprovalDialog } from "./DataRecoveryApprovalDialog";
import { DataRecoveryMergeDialog } from "./DataRecoveryMergeDialog";
import { DataRecoveryMergeReport } from "./DataRecoveryMergeReport";
import { transientSuccess, type TransientInput } from "../../ui/useTransientMessage";

type ScanState =
  | { status: "idle" }
  | { status: "scanning" }
  | { status: "done"; sources: RecoverySource[] }
  | { status: "error"; error: string };

type MergeState =
  | { status: "idle" }
  | { status: "running"; root: string }
  | { status: "done"; root: string; report: RecoveryMergeReport; session: RecoverySession }
  | { status: "error"; root: string; error: string };

type PendingApproval = {
  source: RecoverySource;
  options: RecoveryMergeOptions;
  session: RecoverySession;
};

const EMPTY_COUNTER: RecoveryMergeCounter = {
  imported: 0,
  updated: 0,
  skipped: 0,
  conflicted: 0,
  failed: 0,
};

function reportFromSession(session: RecoverySession): RecoveryMergeReport {
  const counter = (domain: string): RecoveryMergeCounter => {
    const value = session.checkpoints.find((checkpoint) => checkpoint.domain === domain)?.counter;
    return value ? { ...value } : { ...EMPTY_COUNTER };
  };
  return {
    conversations: counter("conversations"),
    skills: counter("skills"),
    tasks: counter("tasks"),
    skillsResynced:
      (session.checkpoints.find((checkpoint) => checkpoint.domain === "finalize")?.counter.failed ??
        0) === 0,
    warnings: session.checkpoints.flatMap((checkpoint) =>
      checkpoint.error ? [`${checkpoint.domain}: ${checkpoint.error}`] : [],
    ),
  };
}

/**
 * 数据找回（0.4.0 P0-2）：扫描本机属于当前账号的其它 identity scope 目录，把对话 / Skill /
 * 任务**合并**进当前账号。
 *
 * 0.4.5 P0：只展示本人目录（同租户且同后端账号 ID，宿主扫描只返回这部分，并在
 * inspect / approve / apply 强制校验）。不再有「其他账号」分组，也不展示别人的登录名。
 *
 * 扫描是显式动作而不是 mount 时自动跑：它要逐个只读打开旧 `user.db`，在有很多历史目录的
 * 机器上不便宜，而且绝大多数用户根本不需要这块——只有丢过数据的人才会点进来。
 * 平时只是一行「扫描」（X10）：长说明收进「了解更多」，扫描后才展开结果；
 * 升级后的异常提示由独立的 `LaunchIntegrityNotice` 放在「数据与存储」顶部。
 */
export function DataRecoverySection({ onResult }: { onResult: (message: TransientInput) => void }) {
  const { t, i18n } = useTranslation("settings");
  const [scan, setScan] = useState<ScanState>({ status: "idle" });
  const [merge, setMerge] = useState<MergeState>({ status: "idle" });
  const [pending, setPending] = useState<RecoverySource | null>(null);
  const [approval, setApproval] = useState<PendingApproval | null>(null);
  const refreshThreadList = useChatStore((s) => s.refreshThreadList);
  const loadWorkspaces = useWorkspaceStore((s) => s.load);
  const loadTasks = useTaskStore((s) => s.loadTasks);

  const runScan = useCallback(async () => {
    setScan({ status: "scanning" });
    try {
      const sources = await invokeCmd(CMD.DATA_RECOVERY_SCAN);
      setScan({ status: "done", sources });
    } catch (e) {
      setScan({ status: "error", error: String(e) });
    }
  }, []);

  const inspectRecovery = async (source: RecoverySource, options: RecoveryMergeOptions) => {
    setPending(null);
    setMerge({ status: "running", root: source.root });
    try {
      const scopeToken = captureAccountScopeToken();
      if (!scopeToken) throw new Error("SCOPE_STALE");
      const inspected = await invokeCmd(CMD.DATA_RECOVERY_SESSION_INSPECT, {
        sourceRoot: source.root,
        options,
        scopeToken,
      });
      setApproval({ source, options, session: inspected });
      setMerge({ status: "idle" });
    } catch (e) {
      setMerge({ status: "error", root: source.root, error: String(e) });
      onResult(t("dataRecovery.merge.failed", { error: String(e) }));
    }
  };

  const applyRecovery = async () => {
    if (!approval) return;
    const { source, options, session: inspected } = approval;
    setMerge({ status: "running", root: source.root });
    try {
      const scopeToken = captureAccountScopeToken();
      if (!scopeToken) throw new Error("SCOPE_STALE");
      const approved =
        inspected.state === "inspect"
          ? await invokeCmd(CMD.DATA_RECOVERY_SESSION_APPROVE, {
              sessionId: inspected.sessionId,
              expectedPlanHash: inspected.planHash,
              scopeToken,
            })
          : inspected;
      const applied = await invokeCmd(CMD.DATA_RECOVERY_SESSION_APPLY, {
        sessionId: approved.sessionId,
        expectedPlanHash: approved.planHash,
        scopeToken,
      });
      const report = reportFromSession(applied);
      setApproval(null);
      setMerge({ status: "done", root: source.root, report, session: applied });
      onResult(transientSuccess(t("dataRecovery.merge.done")));
      // 合并落库后前端 store 还是旧快照：对话列表与任务索引各自重拉一次。
      if (options.conversations) void refreshThreadList();
      if (options.conversations || options.comprehensive) void loadWorkspaces();
      if (options.tasks) void loadTasks();
      // 重新扫描把"当前目录已有 N 条"这层事实同步回列表（同一目录再次合并会全部跳过）。
      void runScan();
    } catch (e) {
      setApproval(null);
      setMerge({ status: "error", root: source.root, error: String(e) });
      onResult(t("dataRecovery.merge.failed", { error: String(e) }));
    }
  };

  const scanning = scan.status === "scanning";
  const merging = merge.status === "running";
  // 宿主只返回本人目录；这里再按标记过滤一次，任何不属于当前账号的条目都不渲染。
  const sources =
    scan.status === "done" ? scan.sources.filter((source) => source.matchesCurrentAccount) : [];

  const formatTime = (ms: number | null) =>
    ms === null
      ? t("dataRecovery.source.noActivity")
      : t("dataRecovery.source.lastActivity", {
          time: new Date(ms).toLocaleString(i18n.language),
        });

  return (
    <>
      <SettingsSection title={t("dataRecovery.title")} icon={<ArchiveRestore size={16} />}>
        <SettingsControlRow
          title={t("dataRecovery.scan.title")}
          description={
            <>
              {t("dataRecovery.scan.desc")}
              <SettingsLearnMore title={t("dataRecovery.title")}>
                <p>{t("dataRecovery.desc")}</p>
              </SettingsLearnMore>
            </>
          }
        >
          <SettingsActionButton onClick={() => void runScan()} disabled={scanning || merging}>
            {scanning ? (
              <RingSpinner size={14} />
            ) : (
              <span className="inline-flex items-center gap-1.5">
                <Search size={14} />
                {scan.status === "done"
                  ? t("dataRecovery.scan.rescan")
                  : t("dataRecovery.scan.action")}
              </span>
            )}
          </SettingsActionButton>
        </SettingsControlRow>

        {scan.status === "error" ? (
          <div className="px-4 py-3">
            <InlineAlert tone="danger">
              {t("dataRecovery.scan.failed", { error: scan.error })}
            </InlineAlert>
          </div>
        ) : null}

        {scan.status === "done" && sources.length === 0 ? (
          <div className="px-4 py-3.5 text-caption text-fg-subtle">
            {t("dataRecovery.scan.empty")}
          </div>
        ) : null}

        {sources.map((source) => (
          <SourceRow
            key={source.root}
            source={source}
            merge={merge}
            disabled={merging}
            formatTime={formatTime}
            onMerge={() => setPending(source)}
          />
        ))}
      </SettingsSection>

      {pending ? (
        <DataRecoveryMergeDialog
          source={pending}
          onCancel={() => setPending(null)}
          onConfirm={(options) => void inspectRecovery(pending, options)}
        />
      ) : null}
      {approval ? (
        <DataRecoveryApprovalDialog
          source={approval.source}
          session={approval.session}
          applying={merging}
          onCancel={() => setApproval(null)}
          onApprove={() => void applyRecovery()}
        />
      ) : null}
    </>
  );
}

function SourceRow({
  source,
  merge,
  disabled,
  formatTime,
  onMerge,
}: {
  source: RecoverySource;
  merge: MergeState;
  disabled: boolean;
  formatTime: (ms: number | null) => string;
  onMerge: () => void;
}) {
  const { t } = useTranslation("settings");
  const owner =
    source.ownerUsername ?? source.backendUserId ?? t("dataRecovery.source.unknownOwner");
  // 列表只剩本账号的目录（扫描后已筛过），所以不再标「疑似本账号」。
  const badges = [
    t("dataRecovery.source.tenant", { tenant: source.tenantId }),
    source.legacyFlat ? t("dataRecovery.source.legacyFlat") : null,
  ].filter((value): value is string => Boolean(value));
  const isThisRow = merge.status !== "idle" && merge.root === source.root;

  return (
    <div className="space-y-2 px-4 py-3.5">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-body font-medium text-fg">{owner}</span>
            {badges.map((badge) => (
              <span
                key={badge}
                className="rounded-chat-tag bg-chat-inset px-1.5 py-0.5 text-caption text-fg-muted"
              >
                {badge}
              </span>
            ))}
          </div>
          <p className="text-caption text-fg-muted">
            {t("dataRecovery.source.stats", {
              conversations: source.conversationCount,
              skills: source.skillCount,
              tasks: source.taskCount,
            })}
            {" · "}
            {formatTime(source.lastActivityAt)}
          </p>
          <p className="truncate font-mono text-caption text-fg-subtle" title={source.root}>
            {source.root}
          </p>
        </div>
        <SettingsActionButton inline onClick={onMerge} disabled={disabled || source.schemaTooNew}>
          {isThisRow && merge.status === "running" ? (
            <span className="inline-flex items-center gap-1.5">
              <RingSpinner size={14} />
              {t("dataRecovery.merge.running")}
            </span>
          ) : (
            t("dataRecovery.source.merge")
          )}
        </SettingsActionButton>
      </div>

      {source.schemaTooNew ? (
        <InlineAlert tone="warning">{t("dataRecovery.source.schemaTooNew")}</InlineAlert>
      ) : null}

      {isThisRow && merge.status === "done" ? (
        <DataRecoveryMergeReport report={merge.report} session={merge.session} />
      ) : null}
      {isThisRow && merge.status === "error" ? (
        <InlineAlert tone="danger">
          {t("dataRecovery.merge.failed", { error: merge.error })}
        </InlineAlert>
      ) : null}
    </div>
  );
}
