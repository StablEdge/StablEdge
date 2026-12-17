/**
 * 看板上的移动（拖放或 Alt+←/→）：按 `moveVerdict` 判断，放行的调现有任务命令，
 * 不放行的给出原因；命令失败把错误留给看板顶部的提示条。
 *
 * 「开始」（`assign`）不调任何宿主命令：交给 `onAssign` 在卡片上弹出负责人选择，
 * 选好后走现有的 `issue_reassign`，卡片由数据驱动移到「进行中」（不乐观移动）。
 * 本人任务的开始 / 停下（Q322）直接走 `store.selfStart` / `store.selfStop`；同事派给我的任务走派任务那套
 * 「开始做 / 撤回开始」（`runReceivedStart`）。
 */
import { useCallback, useState } from "react";
import { runReceivedStart } from "../colleague/receivedStart";
import { useIssuesStore } from "../issuesStore";
import type { IssueListRow } from "../list/groupRows";
import { COMPLETE_OUTCOME } from "../list/rowActions";
import { moveVerdict, type BoardMoveCommand } from "./boardLogic";
import type { BoardColumnKey } from "./constants";

/** 最近一次没成的移动：命令失败（`error`）或不允许（`blockedKey`）。 */
export type BoardMoveNotice = { kind: "error"; error: unknown } | { kind: "blocked"; key: string };

export function runMove(command: BoardMoveCommand, issueId: string): Promise<void> {
  const store = useIssuesStore.getState();
  switch (command) {
    case "close":
      return store.close(issueId, COMPLETE_OUTCOME, "");
    case "resume":
      return store.resume(issueId, "");
    case "selfStart":
      return store.selfStart(issueId);
    case "selfStop":
      return store.selfStop(issueId);
    case "receivedStart":
      return runReceivedStart(issueId, "start");
    case "receivedStop":
      return runReceivedStart(issueId, "stop");
    // Agent / 同事的「停下」在规则表里没放行（宿主还没有合适命令）；「开始」在 `move` 里就分走了。
    case "stop":
    case "assign":
      return Promise.resolve();
  }
}

export function useBoardMove(onAssign: (row: IssueListRow) => void) {
  const [notice, setNotice] = useState<BoardMoveNotice | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const move = useCallback(
    async (row: IssueListRow, to: BoardColumnKey): Promise<boolean> => {
      const verdict = moveVerdict(row, to);
      if (!verdict) return false;
      if (!verdict.ok) {
        setNotice({ kind: "blocked", key: verdict.labelKey });
        return false;
      }
      setNotice(null);
      if (verdict.command === "assign") {
        onAssign(row);
        return false;
      }
      setBusyId(row.id);
      try {
        await runMove(verdict.command, row.id);
        return true;
      } catch (error) {
        setNotice({ kind: "error", error });
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [onAssign],
  );

  const dismiss = useCallback(() => setNotice(null), []);
  /** 卡片上改负责人失败：同移动失败，顶部给出提示。 */
  const fail = useCallback((error: unknown) => setNotice({ kind: "error", error }), []);
  /** 卡片上选了原负责人、没有调命令：同不允许的移动，顶部给出说明。 */
  const inform = useCallback((key: string) => setNotice({ kind: "blocked", key }), []);

  return { move, notice, dismiss, fail, inform, busyId };
}
