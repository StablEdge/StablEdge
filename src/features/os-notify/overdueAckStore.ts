/**
 * 逾期提醒「只提醒一次」（Q-138）：点过「知道了」或从提醒里打开过任务的，记在本机（按账号隔离），
 * 之后不再出现；任务的截止时间改过、再次逾期时算一条新的提醒。
 *
 * 只是界面上的记号，不写任务库、不同步到别的设备：换一台电脑会再提醒一次。
 * 存成 [任务 id, 当时的截止时间] 的数组（保持先后，超出上限丢最早的）；读不出来按没有记录处理。
 *
 * 本机提醒（`overdueReminder`）和团队版消息中心的逾期条目共用这一份；放在 os-notify 而不是消息中心目录，
 * 是因为 StablEdge Me 剥掉消息中心后本机提醒还要用（D12b F6）。消息中心原位置留转出。
 */
import { create } from "zustand";
import { logger } from "../../platform/log";
import { scopedLocalStorage } from "../../platform/scopedStorage";

/** 已经点过「知道了」的逾期提醒：任务 id → 当时的截止时间。 */
export type OverdueAck = Readonly<Record<string, number>>;

/** 「知道了」过的逾期提醒最多记这么多条，超出先丢最早的。 */
export const OVERDUE_ACK_MAX = 300;
/** 本地记「知道了」的键（按账号隔离，见 platform/scopedStorage）；沿用原值，老记录照常读到。 */
export const OVERDUE_ACK_STORAGE_KEY = "message-center.overdue-ack";

type AckPair = [issueId: string, dueAt: number];

function isAckPair(value: unknown): value is AckPair {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "string" &&
    typeof value[1] === "number"
  );
}

function readPairs(): AckPair[] {
  try {
    const raw = scopedLocalStorage.getItem(OVERDUE_ACK_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isAckPair) : [];
  } catch (error) {
    logger.debug("[messages] 逾期提醒记录读不出来，按没有处理:", error);
    return [];
  }
}

function writePairs(pairs: readonly AckPair[]): void {
  try {
    scopedLocalStorage.setItem(OVERDUE_ACK_STORAGE_KEY, JSON.stringify(pairs));
  } catch (error) {
    logger.debug("[messages] 逾期提醒记录写不进去，本次打开期间仍然有效:", error);
  }
}

interface OverdueAckState {
  acks: OverdueAck;
  /** 从本机读一次（打开消息中心或算逾期提醒时调；换号后下次读到的是新账号的）。 */
  load: () => void;
  /** 记下「这条逾期提醒看过了」。 */
  ack: (issueId: string, dueAt: number) => void;
}

const NO_ACKS: OverdueAck = {};

export const useOverdueAckStore = create<OverdueAckState>((set) => ({
  acks: NO_ACKS,
  load: () => set({ acks: Object.fromEntries(readPairs()) }),
  ack: (issueId, dueAt) => {
    const pairs: AckPair[] = [
      ...readPairs().filter(([id]) => id !== issueId),
      [issueId, dueAt] satisfies AckPair,
    ].slice(-OVERDUE_ACK_MAX);
    writePairs(pairs);
    set({ acks: Object.fromEntries(pairs) });
  },
}));
