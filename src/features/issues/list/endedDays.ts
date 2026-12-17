/**
 * 已结束页签的分批与按日子分段（待办历史 F6，界面稿 1）：今天 / 最近 7 天 / 更早三段。
 * 纯函数：只按本地时区算日历日，不碰 i18n，便于单测。行的先后沿用调用方给的（按结束时间倒序）。
 */
import { calendarDayDiff } from "../issueTime";
import { ENDED_BANDS, ENDED_RECENT_DAYS, type EndedBandKey } from "./endedConstants";
import type { EndedRow } from "./endedRowTypes";

export interface EndedBand<R extends EndedRow = EndedRow> {
  key: EndedBandKey;
  rows: R[];
}

export interface EndedPage<R extends EndedRow = EndedRow> {
  /** 有行的段，顺序固定为今天、最近 7 天、更早。 */
  bands: EndedBand<R>[];
  /** 这一批画了几条。 */
  shown: number;
  total: number;
}

/**
 * 行算在哪一天：任务看结束时间（老数据没有时用最后更新时间），派出记录看那一次结束的时间，
 * 我拒绝的看拒绝的时间，其余行看最后更新时间。
 */
export function endedAtOf(row: EndedRow): number {
  if (row.kind === "dispatch" || row.kind === "declined") return row.endedAt;
  return row.kind === "issue" ? (row.issue.endedAt ?? row.updatedAt) : row.updatedAt;
}

/** 今天（含时钟误差落在将来的）、往前 `ENDED_RECENT_DAYS` 天以内、更早。 */
export function endedBandOf(at: number, now: number): EndedBandKey {
  const diff = calendarDayDiff(at, now);
  if (diff >= 0) return "today";
  return -diff <= ENDED_RECENT_DAYS ? "recent" : "earlier";
}

/** 分段，段内保持原顺序；没有行的段不出现。 */
export function endedBands<R extends EndedRow>(rows: readonly R[], now: number): EndedBand<R>[] {
  return ENDED_BANDS.map((key) => ({
    key,
    rows: rows.filter((row) => endedBandOf(endedAtOf(row), now) === key),
  })).filter((band) => band.rows.length > 0);
}

/**
 * 画前 `limit` 条；正在看的那条排在更后面时（详情里按 ↑↓ 走过去的）一直画到它为止，免得列表上找不到。
 */
export function endedPage<R extends EndedRow>(
  rows: readonly R[],
  limit: number,
  activeId: string | null,
  now: number,
): EndedPage<R> {
  // 找不到（或没有正在看的）时 findIndex 是 -1，加一后为 0，不影响 limit。
  const throughActive = rows.findIndex((row) => row.id === activeId) + 1;
  const shown = Math.min(rows.length, Math.max(limit, throughActive));
  return { bands: endedBands(rows.slice(0, shown), now), shown, total: rows.length };
}
