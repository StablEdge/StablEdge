import type { DocxRun } from "../../../generated/commands";
import type { DocxReviewView } from "../constants";
import { cssFontFamily } from "../ui/docxFontStack";
import { runReviewDisplay } from "../ui/review/docxReviewModel";
import { layoutAdvances, measureChars, type LbMeasureRequest } from "./charMeasure";
import { isNewline, isTab } from "./chars";
import type { LbChar } from "./lineItems";
import type { LbCharSource, LbParagraphFont } from "./paragraphCharTypes";

/**
 * 注音 run（w:ruby，见 ui/docxRuby）在断行里的口径：
 * - 整个 run 是一个不可拆的单位：第二个字起都标 glue（canBreakBefore 不在它们前面断）；
 * - 宽度取 max(被注字宽, 注音宽)：注音更宽时差额均摊到每个被注字上（落版用 letter-spacing 补，被注字均匀撑开）。
 * 注音字只在正文部分（text）出现时生效；被删文字照旧。
 */

const PX_PER_PT = 96 / 72;

function rubyRequests(
  run: DocxRun,
  view: DocxReviewView,
  paragraph: LbParagraphFont,
): LbMeasureRequest[] {
  const ruby = run.ruby;
  if (!ruby?.text || !runReviewDisplay(run, view).text) return [];
  const family = cssFontFamily(
    ruby.style.fontFamily ?? run.style.fontFamily ?? paragraph.fontFamily,
  );
  const sizeHalfPt = ruby.style.sizeHalfPt ?? run.style.sizeHalfPt ?? paragraph.sizeHalfPt;
  if (!family || !sizeHalfPt) return [];
  const font = {
    family,
    sizePx: (sizeHalfPt / 2) * PX_PER_PT,
    bold: Boolean(ruby.style.bold),
    italic: Boolean(ruby.style.italic),
  };
  return Array.from(ruby.text)
    .filter((ch) => !isTab(ch) && !isNewline(ch))
    .map((ch) => ({ font, ch }));
}

/** 这一段注音字的量字请求（整篇预先量字用，见 charPrefetch）；没有注音时为空。 */
export function rubyMeasureRequests(
  runs: readonly DocxRun[],
  view: DocxReviewView,
  paragraph: LbParagraphFont,
): LbMeasureRequest[] {
  if (!runs.some((run) => run.ruby)) return [];
  return runs.flatMap((run) => rubyRequests(run, view, paragraph));
}

/** 就地改 chars：注音 run 的字标 glue，注音更宽时把差额均摊到被注字的 base 上。 */
export function applyRubyUnits(
  chars: LbChar[],
  sources: readonly LbCharSource[],
  runs: readonly DocxRun[],
  view: DocxReviewView,
  paragraph: LbParagraphFont,
): void {
  if (!runs.some((run) => run.ruby)) return;
  for (const run of runs) {
    const requests = rubyRequests(run, view, paragraph);
    if (requests.length === 0) continue;
    const at: number[] = [];
    sources.forEach((source, index) => {
      if (source.runId === run.id && source.part === "text") at.push(index);
    });
    if (at.length === 0) continue;
    at.slice(1).forEach((index) => (chars[index]!.glue = true));
    const rubyWidth = layoutAdvances(requests, measureChars(requests)).reduce((a, b) => a + b, 0);
    const baseWidth = at.reduce((sum, index) => sum + chars[index]!.base, 0);
    const extra = (rubyWidth - baseWidth) / at.length;
    if (extra > 0) at.forEach((index) => (chars[index]!.base += extra));
  }
}
