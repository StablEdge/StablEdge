/**
 * 最近草稿环（Q-286-11）的纯逻辑与跨模块接线：
 * - {@link measureDraftLoss}：一次原文变化拿掉了多少字；
 * - {@link markComposerSubmitted}：发送清空输入框前打记号，这次清空不算丢字；
 * - {@link registerRecentDrafts} / {@link recentDraftsFor}：编辑区 → 「最近草稿」，右键菜单按目标编辑区查，
 *   查不到（气泡编辑、排队编辑器）就不显示这一项。
 */
import { DRAFT_LOSS_SIGNAL_TTL_MS } from "./constants";
import type { DraftVersion } from "./draftHistoryStorage";

export interface DraftLoss {
  /** 旧原文里被拿掉的字数（按字符，不按 UTF-16 码元）。 */
  removed: number;
  /** 同一次变化里有没有放进新内容：有就是「替换」，没有就是「删除」。 */
  inserted: boolean;
}

/** 去掉前后相同的部分，中间旧的那段就是被拿掉的。 */
export function measureDraftLoss(prev: string, next: string): DraftLoss {
  const limit = Math.min(prev.length, next.length);
  let head = 0;
  while (head < limit && prev[head] === next[head]) head += 1;
  let tail = 0;
  while (tail < limit - head && prev[prev.length - 1 - tail] === next[next.length - 1 - tail]) {
    tail += 1;
  }
  const removed = Array.from(prev.slice(head, prev.length - tail)).length;
  return { removed, inserted: next.length - tail > head };
}

const submittedAt = new WeakMap<HTMLElement, number>();

/** 发送清空编辑区前调用：紧接着的那次原文变化不算丢字。 */
export function markComposerSubmitted(el: HTMLElement): void {
  submittedAt.set(el, Date.now());
}

/** 取走发送记号；过期的记号当作没有。 */
export function takeSubmitted(el: HTMLElement, now = Date.now()): boolean {
  const at = submittedAt.get(el);
  submittedAt.delete(el);
  return at !== undefined && now - at <= DRAFT_LOSS_SIGNAL_TTL_MS;
}

export interface RecentDrafts {
  versions: DraftVersion[];
  restore: (version: DraftVersion) => void;
}

type RecentDraftsSource = () => RecentDrafts;

const sources = new WeakMap<HTMLElement, RecentDraftsSource>();

/** 主输入框挂载时登记；返回注销函数。 */
export function registerRecentDrafts(el: HTMLElement, source: RecentDraftsSource): () => void {
  sources.set(el, source);
  return () => {
    if (sources.get(el) === source) sources.delete(el);
  };
}

/** 右键菜单打开时取这个编辑区的最近草稿；没登记过返回 null。 */
export function recentDraftsFor(el: HTMLElement): RecentDrafts | null {
  return sources.get(el)?.() ?? null;
}
