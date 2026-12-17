/**
 * 预置显示条件的纯计算（不碰 store，单测直接调）；usePresetContext 拿 store 数据喂进来。
 */
import type { AgentOutputRow, IssueRecord } from "../../../generated/commands";
import type { Thread } from "../../../entities/chat/coreTypes";
import { MS_PER_SECOND } from "./motionConstants";
import { PRESET_RECENT_ARTIFACT_DAYS } from "./presets";

const MS_PER_DAY = 24 * 60 * 60 * MS_PER_SECOND;
/** 任务的派生状态里只有这一个是结束。 */
const ISSUE_STATUS_ENDED = "ended";

export function countOtherThreads(threads: readonly Thread[], threadId: string | null): number {
  return threads.reduce((n, thread) => (thread.id === threadId ? n : n + 1), 0);
}

export function countOpenIssues(issues: readonly IssueRecord[]): number {
  return issues.reduce((n, issue) => (issue.status === ISSUE_STATUS_ENDED ? n : n + 1), 0);
}

/** 最近几天里最新产出的文件名（created_at 是秒）。 */
export function recentArtifactName(
  items: readonly AgentOutputRow[],
  nowMs: number,
  days = PRESET_RECENT_ARTIFACT_DAYS,
): string | null {
  const since = nowMs - days * MS_PER_DAY;
  let best: AgentOutputRow | null = null;
  for (const item of items) {
    if (item.created_at * MS_PER_SECOND < since) continue;
    if (!best || item.created_at > best.created_at) best = item;
  }
  return best?.file_name || null;
}
