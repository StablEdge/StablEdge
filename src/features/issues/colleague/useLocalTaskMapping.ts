/**
 * 派任务卡问宿主：这条 share 在本机有没有映射（`issue_colleague_task_action` 的只读动作 `lookup`，
 * 不连 UB、不写库）。不看前端任务列表：已结束、已归档的任务不一定在列表里，按列表判断会误报「补建待办」。
 *
 * 查询中或失败时是 `unknown`，卡片既不给「去待办」也不给「补建待办」，免得误导。
 * 宿主回 `mapping.state = deleted`（本机待办已删除，Q261）时是 `deleted`，卡片据 `restorable` 给「去恢复」。
 */
import { useCallback, useEffect, useState } from "react";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import type { IssueRecord } from "../../../generated/commands";
import { isLocalOpen } from "./inProgress";
import { colleagueInfoOf } from "./kindGuards";
import { ASSIGNEE_ACTION, HOST_MAPPED_STATE, LOCAL_MAPPING } from "./taskActionConstants";

export type LocalTaskMapping =
  | { kind: typeof LOCAL_MAPPING.unknown }
  | { kind: typeof LOCAL_MAPPING.none }
  | {
      kind: typeof LOCAL_MAPPING.mapped;
      issueId: string;
      /** 本机「开始做」的时间（Q272③a），卡上按它显示「处理中」。 */
      startedAt: number | null;
      /** 本机任务还开着（关掉的不算处理中）。 */
      localOpen: boolean;
    }
  | {
      kind: typeof LOCAL_MAPPING.deleted;
      issueId: string;
      /** 本机能否恢复（宿主 `restorable`：只看来源与角色，接收方在途的派任务也能恢复）。 */
      restorable: boolean;
    };

const UNKNOWN: LocalTaskMapping = { kind: LOCAL_MAPPING.unknown };

export interface LocalTaskMappingState {
  mapping: LocalTaskMapping;
  /** 动作（接受、补建）成功、宿主回了本机任务时直接记下，不必再查一次。 */
  setMapped: (issue: IssueRecord) => void;
  /** 本机状态变了（如「去恢复」成功）后重查一次。 */
  reload: () => void;
}

async function lookup(shareUuid: string): Promise<LocalTaskMapping> {
  const result = await invokeCmd(CMD.ISSUE_COLLEAGUE_TASK_ACTION, {
    input: { shareUuid, action: ASSIGNEE_ACTION.lookup, text: null },
    scopeToken: requireAccountScopeToken(),
  });
  const deleted = deletedOf(result.mapping);
  if (deleted) return deleted;
  return result.issue ? mappedOf(result.issue) : { kind: LOCAL_MAPPING.none };
}

/** 宿主 `MappedState::Deleted`；其余形状（含旧宿主不带）返回 null，按 issue 有无判断。 */
export function deletedOf(raw: unknown): LocalTaskMapping | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (record.state !== HOST_MAPPED_STATE.deleted || typeof record.issue_id !== "string") {
    return null;
  }
  return {
    kind: LOCAL_MAPPING.deleted,
    issueId: record.issue_id,
    restorable: record.restorable === true,
  };
}

function mappedOf(issue: IssueRecord): LocalTaskMapping {
  return {
    kind: LOCAL_MAPPING.mapped,
    issueId: issue.id,
    startedAt: colleagueInfoOf(issue)?.startedAt ?? null,
    localOpen: isLocalOpen(issue),
  };
}

/**
 * `enabled` 为 false（自己派出的、UB 还是 pending 等）时不查。`status` 变了（例如刚接受）重查一次。
 * 结果按 share 记，换了 share 之前的结果不再用。
 */
export function useLocalTaskMapping(
  shareUuid: string,
  status: string | null | undefined,
  enabled: boolean,
): LocalTaskMappingState {
  const [found, setFound] = useState<{ shareUuid: string; mapping: LocalTaskMapping } | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    lookup(shareUuid)
      .then((mapping) => {
        if (alive) setFound({ shareUuid, mapping });
      })
      .catch((error: unknown) => {
        logger.warn("[issues] colleague task mapping lookup failed", error);
      });
    return () => {
      alive = false;
    };
  }, [shareUuid, status, enabled, round]);

  const setMapped = useCallback(
    (issue: IssueRecord) => setFound({ shareUuid, mapping: mappedOf(issue) }),
    [shareUuid],
  );
  const mapping = found && found.shareUuid === shareUuid ? found.mapping : UNKNOWN;
  const reload = useCallback(() => setRound((n) => n + 1), []);
  return { mapping, setMapped, reload };
}
