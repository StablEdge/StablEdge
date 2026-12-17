/**
 * 专注轮次里日志文件那一段：每类报错一节，写明哪个文件、命中了什么、同类合并了多少条，附命中
 * 那一刻截下的前后文（宿主已脱敏）。一个文件最多列 `MAX_HITS_PER_TURN` 类。
 */
import type { TFunction } from "i18next";
import { fileHitSummary, fileLabel, MAX_HITS_PER_TURN, type FocusFileHit } from "./focusFiles";
import type { FocusFileWatch } from "./focusFileStore";
import { fenced } from "./focusTerminalTurn";

const ALERT_LINE_MAX_CHARS = 200;

export function fileTurnSections(
  taken: [FocusFileWatch, FocusFileHit[]][],
  t: TFunction,
): string[] {
  return taken.flatMap(([watch, hits]) => {
    const name = fileLabel(watch.target, t);
    const sections = hits.slice(0, MAX_HITS_PER_TURN).map((hit) => {
      const head = t("focus.auto.file", { name, reason: fileHitSummary(hit, t) });
      return hit.excerpt.trim() ? `${head}\n${fenced(hit.excerpt.trimEnd())}` : head;
    });
    const more = hits.length - MAX_HITS_PER_TURN;
    return more > 0 ? [...sections, t("focus.file.moreHits", { count: more })] : sections;
  });
}

/** 远程投送的提醒：每类一条，只带命中行。 */
export function fileAlertLines(taken: [FocusFileWatch, FocusFileHit[]][], t: TFunction): string[] {
  return taken.flatMap(([watch, hits]) =>
    hits.slice(0, MAX_HITS_PER_TURN).map((hit) => {
      const head = t("focus.remote.alert", {
        name: fileLabel(watch.target, t),
        reason: fileHitSummary(hit, t),
      });
      return `${head}\n${hit.line.trim().slice(0, ALERT_LINE_MAX_CHARS)}`;
    }),
  );
}
