import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useChatStore } from "../../../stores/chatStore";
import { resolveThreadDisplayTitle } from "../../../stores/chatActions/threadTitle";
import { useSlaveTones } from "./linkStatus";
import { useThreadLinkStore } from "./threadLinkStore";
import { LINK_DOT_TONE } from "./constants";
import { pendingBySource, sortForMenu, type SlaveStatusRow } from "./slaveStatusModel";
import { EMPTY_MASTER_QUESTIONS, useQuestionStore } from "./question/questionStore";
import { QUESTION_STATUS } from "./question/constants";
import { useMasterPendingCount } from "./question/useMasterPendingCount";

export interface SlaveMenuRow extends SlaveStatusRow {
  title: string;
}

export interface SlaveMenuData {
  rows: SlaveMenuRow[];
  /** 按从对话顺序的状态（给状态点汇总用）。 */
  tones: SlaveStatusRow["tone"][];
  pendingTotal: number;
}

/** 标签栏从对话下拉的数据：状态、标题、各自待确定数，按下拉顺序排好。 */
export function useSlaveMenuRows(masterId: string): SlaveMenuData {
  const { t } = useTranslation("chat");
  const group = useThreadLinkStore((s) => s.groups[masterId]);
  const groups = useMemo(() => (group ? [group] : []), [group]);
  const toneById = useSlaveTones(groups);
  const threads = useChatStore((s) => s.threads);
  const pendingTotal = useMasterPendingCount(masterId);
  const questions = useQuestionStore(
    (s) => (s.byMaster[masterId] ?? EMPTY_MASTER_QUESTIONS).questions,
  );
  // 从对话最多十几个，每次渲染直接算，不做缓存。
  const pending = pendingBySource(questions, QUESTION_STATUS.PENDING);
  const ordered = (group?.slaves ?? []).map((slave) => {
    const id = slave.thread_id;
    const title =
      resolveThreadDisplayTitle(threads.find((thread) => thread.id === id)?.title ?? "") ||
      t("masterSlave.untitled");
    return { id, title, tone: toneById[id] ?? LINK_DOT_TONE.IDLE, pending: pending[id] ?? 0 };
  });
  return { rows: sortForMenu(ordered), tones: ordered.map((row) => row.tone), pendingTotal };
}
