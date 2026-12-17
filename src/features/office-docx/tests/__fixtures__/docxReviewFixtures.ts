import { createElement, type ComponentProps, type ReactElement } from "react";
import { render } from "@testing-library/react";

import type {
  DocxBlock,
  DocxComment,
  DocxInspectResult,
  DocxRun,
  DocxRunRevision,
  DocxRunRevisionKind,
} from "../../../../generated/commands";
import type { DocxReviewView } from "../../constants";
import type { DocxParagraphModel } from "../../ui/review/docxReviewModel";
import { DocxParagraphBlock } from "../../ui/DocxParagraphBlock";
import { DocxReviewProvider } from "../../ui/review/DocxReviewProvider";

/** 批注 / 修订测试夹具：段落 text 按最终版口径由各 run.text 拼成（与 worker 一致）。 */

export const PLAIN_RUN_STYLE: DocxRun["style"] = {
  bold: false,
  italic: false,
  underline: false,
  color: "000000",
  sizeHalfPt: 22,
};

export function rev(kind: DocxRunRevisionKind, author = "张三", id = `${kind}-1`): DocxRunRevision {
  return { kind, id, author, date: "2026-11-01T08:00:00Z" };
}

export function run(id: string, text: string, extra: Partial<DocxRun> = {}): DocxRun {
  return { id, text, style: PLAIN_RUN_STYLE, ...extra };
}

export function paragraph(
  id: string,
  runs: DocxRun[],
  extra: Partial<DocxParagraphModel> = {},
): DocxParagraphModel {
  return {
    kind: "paragraph",
    id,
    text: runs.map((item) => item.text).join(""),
    runs,
    style: { align: "left" },
    ...extra,
  };
}

export function comment(id: string, extra: Partial<DocxComment> = {}): DocxComment {
  return {
    id,
    author: "李四",
    text: `批注 ${id}`,
    date: "2026-11-02T09:30:00Z",
    anchor: {
      start: { blockId: "p1", paragraphId: "p1", runId: "r1", offset: 0 },
      end: { blockId: "p1", paragraphId: "p1", runId: "r1", offset: 2 },
    },
    ...extra,
  };
}

const noop = () => {};

export function paragraphElement(
  block: DocxParagraphModel,
  props: Partial<ComponentProps<typeof DocxParagraphBlock>> = {},
): ReactElement {
  return createElement(DocxParagraphBlock, {
    block,
    editable: false,
    defaultFontFamily: null,
    grid: null,
    onEditStart: noop,
    onEditEnd: noop,
    onParagraphChange: noop,
    blockIndex: 1,
    ...props,
  });
}

type ReviewModel = Pick<DocxInspectResult, "comments" | "revisions" | "people"> & {
  blocks?: DocxBlock[];
};

/** 在 DocxReviewProvider 里渲染（文案未初始化 i18n 时为 key 本身）。 */
export function renderWithReview(ui: ReactElement, view: DocxReviewView, model: ReviewModel = {}) {
  const fullModel = {
    blocks: [],
    revisions: [{ key: "rev1", kind: "ins" as const, id: "1" }],
    ...model,
  };
  return render(createElement(DocxReviewProvider, { model: fullModel, view, children: ui }));
}

/** 覆盖四种内容修订的段落：最终版 = 「甲新乙移入」，原始版 = 「甲旧乙移出」。 */
export function mixedRevisionParagraph(): DocxParagraphModel {
  return paragraph("p1", [
    run("r1", "甲"),
    run("r2", "新", { revision: rev("ins") }),
    run("r3", "", { revision: rev("del", "王五"), deletedText: "旧" }),
    run("r4", "乙"),
    run("r5", "", { revision: rev("moveFrom"), deletedText: "移出" }),
    run("r6", "移入", { revision: rev("moveTo") }),
  ]);
}
