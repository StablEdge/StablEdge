import type { DocxRun } from "../../../generated/commands";
import type { DocxParagraphModel } from "../ui/review/docxReviewModel";
import { RANGE_RUN_SUFFIX } from "./docxRangeConstants";
import { PLAIN_STYLE } from "./docxTrackedEdit";

/**
 * 跨段替换在本地模型上用到的 run 切片：偏移都按段落最终版 text（UTF-16），与 worker 同口径。
 * 没有文字的 run（图片、域符、已删除的字）落在位置 p：属于 [from, to) 当 from ≤ p < to，
 * 段末切片（to = 段长）还收 p = to 的。
 */
export function sliceRuns(runs: readonly DocxRun[], from: number, to: number): DocxRun[] {
  const total = runs.reduce((sum, run) => sum + run.text.length, 0);
  const out: DocxRun[] = [];
  let offset = 0;
  for (const run of runs) {
    const start = offset;
    const end = offset + run.text.length;
    offset = end;
    if (run.text.length === 0) {
      if (start >= from && (start < to || (start === to && to === total))) out.push(run);
      continue;
    }
    const cutStart = Math.max(from, start);
    const cutEnd = Math.min(to, end);
    if (cutStart >= cutEnd) continue;
    const text = run.text.slice(cutStart - start, cutEnd - start);
    const id = cutStart === start ? run.id : `${run.id}${RANGE_RUN_SUFFIX}${cutStart}`;
    out.push({ ...run, id, text });
  }
  return out;
}

export function textOfRuns(runs: readonly DocxRun[]): string {
  return runs.map((run) => run.text).join("");
}

/** 区间里第一个有字的 run（新文字借它的字符格式）。 */
export function firstTextRun(runs: readonly DocxRun[]): DocxRun | undefined {
  return runs.find((run) => run.text.length > 0);
}

/** 新文字的字符格式：被删的第一个字 → 首段保留部分的最后一个字 → 末段保留部分的第一个字 → 缺省。 */
export function templateStyle(
  deleted: readonly DocxRun[],
  head: readonly DocxRun[],
  tail: readonly DocxRun[],
): DocxRun["style"] {
  const lastHead = [...head].reverse().find((run) => run.text.length > 0);
  return (firstTextRun(deleted) ?? lastHead ?? firstTextRun(tail))?.style ?? PLAIN_STYLE;
}

/** 新文字的 run；空串不出 run。 */
export function newTextRuns(
  paragraphId: string,
  index: number,
  text: string,
  style: DocxRun["style"],
  revision: DocxRun["revision"] = null,
): DocxRun[] {
  if (!text) return [];
  const run: DocxRun = { id: `${paragraphId}${RANGE_RUN_SUFFIX}-new${index}`, text, style };
  return [revision ? { ...run, revision } : run];
}

/** 以 template 的段落格式（末段）做一个新段落。 */
export function paragraphFrom(
  template: DocxParagraphModel,
  id: string,
  runs: DocxRun[],
  anchors: DocxParagraphModel["anchors"],
): DocxParagraphModel {
  return { ...template, id, runs, text: textOfRuns(runs), anchors: anchors ?? null };
}

/** 两段的锚定对象合到一起（都没有时为 null）。 */
export function mergeAnchors(
  first: DocxParagraphModel["anchors"],
  second: DocxParagraphModel["anchors"],
): DocxParagraphModel["anchors"] {
  const merged = [...(first ?? []), ...(second ?? [])];
  return merged.length > 0 ? merged : null;
}
