import type { HistoryEntry } from "../entities/chat/types";
import { historyToolCallChars } from "../entities/chat/wireToolCall";

// 发送上下文的字符兜底预算：仅在历史**极端**长时做尾部保留裁剪，避免请求体
// 失控。单轮长对话（远超万字）很常见，故不做激进的轮数/小字符裁剪——发送上下文
// 应尽量完整，渲染侧的卡顿由"滚动增量加载"解决，而非牺牲上下文。
// 仅在模型 contextWindow 未知时使用（约 133K tokens）。
const MAX_CLIENT_HISTORY_CHARS = 400_000;

// 与 sidecar 估算/压缩口径数值对齐（来源：python/app/agent/context/tokens.py
// CHARS_PER_TOKEN=3、config.py AUTOCOMPACT_TRIGGER_RATIO=0.85）。前端预算必须
// 不低于 sidecar 的 autocompact 阈值（window × ratio），否则字符裁剪会先于智能
// 压缩触发，历史被静默砍掉而压缩永远到不了阈值。
const CHARS_PER_TOKEN = 3;
const AUTOCOMPACT_TRIGGER_RATIO = 0.85;

/**
 * 按模型上下文窗口推导发送预算（字符）。
 *
 * 取 sidecar autocompact 比例阈值（window × 85%，即剩余 15% 触发）换算成
 * 字符，使裁剪兜底永远排在智能压缩之后。窗口未知（用量环尚无数据）时回退
 * 固定 400K。
 */
export function historyCharBudget(contextWindow?: number): number {
  if (!contextWindow || contextWindow <= 0) {
    return MAX_CLIENT_HISTORY_CHARS;
  }
  return Math.floor(contextWindow * AUTOCOMPACT_TRIGGER_RATIO) * CHARS_PER_TOKEN;
}

export function estimateHistoryChars(entries: HistoryEntry[]): number {
  let total = 0;
  for (const e of entries) {
    total += (e.content ?? "").length;
    if (e.image_attachments) {
      total += JSON.stringify(e.image_attachments).length;
    }
    if (e.tool_calls) {
      for (const tc of e.tool_calls) {
        total += historyToolCallChars(tc);
      }
    }
  }
  return total;
}

function entryChars(entry: HistoryEntry): number {
  return (
    (entry.content ?? "").length +
    (entry.image_attachments ? JSON.stringify(entry.image_attachments).length : 0) +
    (entry.tool_calls ? entry.tool_calls.reduce((sum, tc) => sum + historyToolCallChars(tc), 0) : 0)
  );
}

/**
 * 把平铺 history 折成"不可拆分的裁剪单元"。
 *
 * `ai(tool_calls)` 与紧随其后的全部 `role=tool` 结果同属一个回合：并行调用的
 * 结果也在同一单元里，要么整体保留要么整体删除。没有对应调用的孤儿结果单独
 * 成组并标记 `orphan`，裁剪时直接剔除（不补造调用 ID）。
 *
 * 跨仓联调结论（`联调/客户端职责与整改要求.md` §三 P0）：按 message 下标切历史
 * 会把窗口起点落在任意 `tool_result` 前，上游必然 400 拒收整个请求。
 */
function groupHistoryTurns(
  history: HistoryEntry[],
): { entries: HistoryEntry[]; orphan: boolean }[] {
  const turns: { entries: HistoryEntry[]; orphan: boolean }[] = [];
  let index = 0;
  while (index < history.length) {
    const entry = history[index];
    index += 1;

    if (entry.type === "ai" && entry.tool_calls?.length) {
      const group = [entry];
      while (index < history.length && history[index].type === "tool") {
        group.push(history[index]);
        index += 1;
      }
      turns.push({ entries: group, orphan: false });
      continue;
    }

    turns.push({ entries: [entry], orphan: entry.type === "tool" });
  }
  return turns;
}

export function trimHistoryToBudget(
  history: HistoryEntry[],
  maxChars: number = MAX_CLIENT_HISTORY_CHARS,
): HistoryEntry[] {
  return trimHistoryToBudgetDetailed(history, maxChars).history;
}

export interface HistoryTrimResult {
  history: HistoryEntry[];
  didTrim: boolean;
  droppedTurns: number;
  /** 被删除前缀的稳定摘要；相同裁剪切点重复构造时保持一致。 */
  trimFingerprint: string;
}

export function resolveTrimCacheEpoch(
  currentEpoch: number,
  previousFingerprint: string,
  nextFingerprint: string,
): { cacheEpoch: number; boundaryChanged: boolean } {
  const cacheEpoch = Math.max(1, Math.floor(currentEpoch) || 1);
  const boundaryChanged = previousFingerprint !== nextFingerprint;
  return {
    // 这里只识别历史重写；epoch 由 Sidecar Coordinator 与同轮其它边界合并。
    cacheEpoch,
    boundaryChanged,
  };
}

export function stableTextFingerprint(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a:${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export function trimHistoryToBudgetDetailed(
  history: HistoryEntry[],
  maxChars: number = MAX_CLIENT_HISTORY_CHARS,
): HistoryTrimResult {
  const totalChars = estimateHistoryChars(history);
  if (totalChars <= maxChars) {
    return { history, didTrim: false, droppedTurns: 0, trimFingerprint: "" };
  }

  const grouped = groupHistoryTurns(history);
  const turns = grouped.filter((turn) => !turn.orphan);
  const kept: HistoryEntry[][] = [];
  let accumulated = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    const chars = turn.entries.reduce((sum, entry) => sum + entryChars(entry), 0);
    if (accumulated + chars > maxChars) {
      break;
    }
    accumulated += chars;
    kept.unshift(turn.entries);
  }

  // 连最新一个回合都超预算时仍整体保留：残缺工具回合是硬性协议错误（上游
  // 400），超预算只是软风险（sidecar 侧还有 microcompaction / 智能压缩）。
  if (kept.length === 0 && turns.length > 0) {
    kept.push(turns[turns.length - 1].entries);
  }
  const dropped = turns.slice(0, Math.max(0, turns.length - kept.length));

  return {
    history: [
      {
        type: "human",
        role: "user",
        content: "[earlier conversation history omitted due to length]",
      },
      ...kept.flat(),
    ],
    didTrim: true,
    droppedTurns: Math.max(0, grouped.length - kept.length),
    trimFingerprint: stableTextFingerprint(JSON.stringify(dropped.flatMap((turn) => turn.entries))),
  };
}
