import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { GitMerge } from "../../shared/ui/icons";
import type { BranchView } from "../../generated/commands";
import { useChatStore } from "../../stores/chatStore";
import { DOCK_CHIP_ICON_SIZE } from "../chat/dock-chips/constants";
import { DockChip, type DockChipSegment } from "../chat/dock-chips/DockChip";
import { LineStats } from "../chat/edit-changes/EditChangeRow";
import { branchesFor, integrationBranchesOf, useSubagentBranchStore } from "./subagentBranchStore";
import { BRANCH_STATE_APPLIED } from "./constants";
import { IntegrationActions, IntegrationBranchRow } from "./IntegrationBranchRow";
import { parseDiffStat, repoName } from "./integrationDiffStat";
import { useIntegrationApply, type IntegrationApplyState } from "./useIntegrationApply";

function singleSecondary(
  integration: BranchView,
  status: IntegrationApplyState,
  t: TFunction<"chat">,
): DockChipSegment {
  if (status.message) {
    return { id: "detail", content: status.message, secondary: true, title: status.message };
  }
  if (integration.pending_merge) {
    const text = t("integration.pending", { name: integration.pending_merge });
    return {
      id: "detail",
      content: text,
      secondary: true,
      className: "text-warning",
      title: text,
    };
  }
  const stat = parseDiffStat(integration.diff_stat);
  if (stat) {
    return {
      id: "detail",
      secondary: true,
      content: (
        <span className="flex items-center gap-1.5">
          {t("dock.chip.toApply", { count: stat.files })}
          <LineStats counts={stat} variant="caption" />
        </span>
      ),
    };
  }
  return { id: "detail", content: integration.diff_stat ?? "", secondary: true };
}

/**
 * 停靠条里的集成分支胶囊：已合进、还没应用到工作区的集成分支，每个仓库各自应用、
 * 各自计入「本对话改动」按批次撤销（方案 §2.4 按仓库集成，不保证跨仓库原子）。
 * 单仓库时「应用到工作区」露在胶囊上；多仓库时胶囊只给汇总，泡泡里每个仓库一行、各带操作。
 */
export function IntegrationBranchBar({
  threadId,
  active,
}: {
  threadId: string | null;
  active: boolean;
}) {
  const { t } = useTranslation("chat");
  const branches = useSubagentBranchStore((state) => branchesFor(state, threadId));
  const pending = useMemo(
    () => integrationBranchesOf(branches).filter((branch) => branch.state !== BRANCH_STATE_APPLIED),
    [branches],
  );
  const isStreaming = useChatStore((state) =>
    threadId ? Boolean(state.streamingByThread[threadId]) : false,
  );
  const wasStreamingRef = useRef(isStreaming);
  const api = useIntegrationApply(threadId);

  useEffect(() => {
    if (!threadId || !active) return;
    void useSubagentBranchStore
      .getState()
      .refresh(threadId)
      .catch(() => undefined);
  }, [threadId, active]);

  useEffect(() => {
    const finished = wasStreamingRef.current && !isStreaming;
    wasStreamingRef.current = isStreaming;
    if (finished && threadId) useSubagentBranchStore.getState().scheduleRefresh(threadId);
  }, [isStreaming, threadId]);

  if (!threadId || pending.length === 0) return null;
  const single = pending.length === 1 ? pending[0] : null;
  const commits = pending.reduce((sum, integration) => sum + integration.commits, 0);
  const segments: DockChipSegment[] = [
    { id: "title", content: t("dock.kind.integration") },
    { id: "commits", content: t("dock.chip.commits", { count: commits }) },
  ];
  if (single) {
    segments.push(singleSecondary(single, api.stateOf(single.repo_key), t));
  } else {
    const names = pending
      .map((integration) => repoName(integration.base_root))
      .join(t("dock.chip.listSeparator"));
    segments.push({ id: "repos", content: names, secondary: true, title: names });
  }
  const singleStat = single ? parseDiffStat(single.diff_stat) : null;

  return (
    <DockChip
      kind="integration"
      testId="integration-branch-chip"
      icon={<GitMerge size={DOCK_CHIP_ICON_SIZE} />}
      segments={segments}
      quickActions={
        single ? (
          <IntegrationActions
            integration={single}
            status={api.stateOf(single.repo_key)}
            isStreaming={isStreaming}
            api={api}
          />
        ) : undefined
      }
      bubble={{
        title: t("integration.title", { commits }),
        end: singleStat ? <LineStats counts={singleStat} variant="caption" /> : undefined,
      }}
    >
      <ul className="space-y-0.5">
        {pending.map((integration) => (
          <IntegrationBranchRow
            key={integration.repo_key}
            integration={integration}
            status={api.stateOf(integration.repo_key)}
            showRepo={!single}
            isStreaming={isStreaming}
            api={api}
          />
        ))}
      </ul>
    </DockChip>
  );
}
