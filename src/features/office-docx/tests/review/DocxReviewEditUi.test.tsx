import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { DocxComment, DocxRevision } from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW } from "../../constants";
import type { DocxModel } from "../../model/docxModel";
import { applyTrackedParagraphEdit, LOCAL_REVISION_PREFIX } from "../../model/docxTrackedEdit";
import { readEditableText } from "../../ui/docxEditableText";
import { DocxCommentThreadCard } from "../../ui/review/DocxCommentThreadCard";
import type { DocxReviewEditing } from "../../ui/review/docxReviewContext";
import { buildCommentThreads, type DocxParagraphModel } from "../../ui/review/docxReviewModel";
import { DocxReviewProvider } from "../../ui/review/DocxReviewProvider";
import { DocxRevisionClickLayer } from "../../ui/review/DocxRevisionPopover";
import { findRevisionOnPage } from "../../ui/review/useDocxReviewEditing";
import {
  comment,
  mixedRevisionParagraph,
  paragraph,
  paragraphElement,
  run,
} from "../__fixtures__/docxReviewFixtures";

vi.mock("react-i18next", () => {
  const t = (key: string, options?: object) =>
    options ? `${key}:${JSON.stringify(options)}` : key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

const INJECTION_TEXT = '<img src=x onerror=alert(1)> <a href="javascript:alert(1)">点我</a>';
const INJECTION_AUTHOR = "<script>alert(1)</script>";

function editingMock(overrides: Partial<DocxReviewEditing> = {}): DocxReviewEditing {
  return {
    revisionMode: false,
    busy: false,
    author: "我",
    revisionOf: () => undefined,
    run: vi.fn(async () => true),
    ...overrides,
  };
}

function renderInReview(
  ui: ReactElement,
  editing: DocxReviewEditing | null,
  model: { comments?: DocxComment[]; revisions?: DocxRevision[] } = {},
) {
  return render(
    <DocxReviewProvider
      model={{ blocks: [], revisions: [], ...model }}
      view={DOCX_REVIEW_VIEW.MARKUP}
      editing={editing}
    >
      {ui}
    </DocxReviewProvider>,
  );
}

describe("edit protection with revision mode", () => {
  it("opens paragraphs with revisions and comments for editing when revision mode is on", () => {
    const onEditStart = vi.fn();
    const view = renderInReview(
      paragraphElement(mixedRevisionParagraph(), { onEditStart }),
      editingMock({ revisionMode: true }),
      { comments: [comment("c1")] },
    );
    const p = view.container.querySelector("p")!;

    fireEvent.doubleClick(p);

    expect(onEditStart).toHaveBeenCalledWith("p1");
    expect(p).not.toHaveAttribute("data-docx-locked");
  });

  it("keeps the phase-2 protection when revision mode is off, and locks while writing", () => {
    const off = renderInReview(paragraphElement(mixedRevisionParagraph()), editingMock());
    expect(off.container.querySelector("p")).toHaveAttribute("data-docx-locked");
    off.unmount();

    const busy = renderInReview(
      paragraphElement(paragraph("p2", [run("r1", "普通")])),
      editingMock({ revisionMode: true, busy: true }),
    );
    expect(busy.container.querySelector("p")).toHaveAttribute("data-docx-locked");
  });

  it("still keeps deleted text non-editable inside an editing paragraph", () => {
    const view = renderInReview(
      paragraphElement(mixedRevisionParagraph(), { editable: true }),
      editingMock({ revisionMode: true }),
    );
    const p = view.container.querySelector("p")!;
    expect(p).toHaveAttribute("contenteditable", "true");
    view.container
      .querySelectorAll("[data-docx-deleted]")
      .forEach((node) => expect(node).toHaveAttribute("contenteditable", "false"));
  });

  it("round-trips a revision-mode edit into local ins / del marks", () => {
    const base = paragraph("p1", [run("r1", "甲乙丙")]);
    const onParagraphChange = vi.fn();
    const view = renderInReview(
      paragraphElement(base, { editable: true, onParagraphChange }),
      editingMock({ revisionMode: true }),
    );
    const p = view.container.querySelector("p")!;
    const textNode = Array.from(p.querySelectorAll("span"))
      .flatMap((span) => Array.from(span.childNodes))
      .find((node) => node.nodeType === Node.TEXT_NODE)!;
    textNode.textContent = "甲新丙";
    fireEvent.blur(p);
    expect(onParagraphChange).toHaveBeenCalledWith("p1", "甲新丙");
    view.unmount();

    const original: DocxModel = {
      page: {
        widthTwips: 1,
        heightTwips: 1,
        margin: { topTwips: 0, rightTwips: 0, bottomTwips: 0, leftTwips: 0 },
      },
      blocks: [base],
      images: [],
      twipsPerInch: 1440,
    };
    const edited = applyTrackedParagraphEdit(original, original, "p1", "甲新丙", "我");
    const block = edited.blocks[0] as DocxParagraphModel;
    const rendered = renderInReview(paragraphElement(block), editingMock({ revisionMode: true }));
    const ins = rendered.container.querySelector("ins")!;
    const del = rendered.container.querySelector("del")!;

    expect(ins.textContent).toBe("新");
    expect(del.textContent).toBe("乙");
    expect(ins.getAttribute("data-docx-revision-id")!.startsWith(LOCAL_REVISION_PREFIX)).toBe(true);
    expect(readEditableText(rendered.container.querySelector("p")!)).toBe("甲新丙");
  });
});

function renderCard(
  editing: DocxReviewEditing | null,
  root: DocxComment,
  replies: DocxComment[] = [],
) {
  const comments = [root, ...replies];
  const [thread] = buildCommentThreads(comments);
  return renderInReview(
    <div style={{ position: "relative" }}>
      <DocxCommentThreadCard thread={thread!} top={0} left={0} active={false} cardRef={() => {}} />
    </div>,
    editing,
    { comments },
  );
}

describe("comment bubble actions", () => {
  it("resolves and reopens a thread", () => {
    const editing = editingMock();
    const view = renderCard(editing, comment("c1"));
    fireEvent.click(screen.getByLabelText("office.docx.review.resolveComment"));
    expect(editing.run).toHaveBeenCalledWith({ kind: "resolve", commentId: "c1", done: true });
    view.unmount();

    const reopened = editingMock();
    renderCard(reopened, comment("c2", { done: true }));
    fireEvent.click(screen.getByLabelText("office.docx.review.reopenComment"));
    expect(reopened.run).toHaveBeenCalledWith({ kind: "resolve", commentId: "c2", done: false });
  });

  it("replies with the revision author and closes the box on success", async () => {
    const editing = editingMock({ author: "审阅人甲" });
    renderCard(editing, comment("c1"));
    fireEvent.click(screen.getByLabelText("office.docx.review.replyComment"));
    const box = screen.getByRole("textbox");
    expect(screen.queryByText("office.docx.review.replyComment")).toBeNull();

    fireEvent.change(box, { target: { value: INJECTION_TEXT } });
    await act(async () => {
      fireEvent.click(screen.getByText("office.docx.review.replyComment"));
    });

    expect(editing.run).toHaveBeenCalledWith({
      kind: "reply",
      parentId: "c1",
      text: INJECTION_TEXT,
      author: "审阅人甲",
    });
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("asks before deleting and does nothing on cancel", () => {
    const editing = editingMock();
    renderCard(editing, comment("c1"), [comment("c1r", { parentId: "c1" })]);

    fireEvent.click(screen.getByLabelText("office.docx.review.deleteComment"));
    expect(screen.getByText("office.docx.review.deleteCommentMessage")).toBeInTheDocument();
    fireEvent.click(screen.getByText("files.menu.cancel"));
    expect(editing.run).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("office.docx.review.deleteComment"));
    fireEvent.click(screen.getByText("office.docx.review.deleteComment"));
    expect(editing.run).toHaveBeenCalledWith({ kind: "deleteComment", commentId: "c1" });
  });

  it("shows no action buttons in read-only use", () => {
    renderCard(null, comment("c1"));
    expect(screen.queryByLabelText("office.docx.review.resolveComment")).toBeNull();
  });
});

describe("literal injection stays text", () => {
  it("renders comment text and author names as text nodes only", () => {
    const view = renderCard(
      editingMock(),
      comment("c1", { text: INJECTION_TEXT, author: INJECTION_AUTHOR }),
      [comment("c2", { parentId: "c1", text: "javascript:alert(2)", author: INJECTION_AUTHOR })],
    );
    const card = view.container.querySelector("[data-docx-comment-thread]")!;

    expect(card.querySelector("img, a, script, [onerror]")).toBeNull();
    expect(card.textContent).toContain(INJECTION_TEXT);
    expect(card.textContent).toContain(INJECTION_AUTHOR);
    expect(card.textContent).toContain("javascript:alert(2)");
  });
});

const REV: DocxRevision = {
  key: "rev1",
  kind: "ins",
  id: "7",
  author: "张三",
  paragraphId: "p0",
  blockId: "p0",
};

function renderLayer(editing: DocxReviewEditing, revisionId = "7") {
  return renderInReview(
    <DocxRevisionClickLayer>
      <div data-docx-page="">
        <p data-docx-block-id="p0">
          <span>前</span>
          <ins data-docx-revision="ins" data-docx-revision-id={revisionId}>
            新
          </ins>
        </p>
      </div>
    </DocxRevisionClickLayer>,
    editing,
  );
}

describe("revision bubble", () => {
  it("pops accept / reject for a clicked revision and closes on outside click", () => {
    const revisionOf = vi.fn(() => REV);
    const editing = editingMock({ revisionOf });
    renderLayer(editing);

    fireEvent.click(screen.getByText("新"));
    expect(revisionOf).toHaveBeenCalledWith("7", "ins", "p0");
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    fireEvent.click(screen.getByText("前"));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByText("新"));
    fireEvent.click(screen.getByText("office.docx.review.reject"));
    expect(editing.run).toHaveBeenCalledWith({ kind: "reject", revision: REV });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not pop for unsaved local revisions", () => {
    renderLayer(editingMock({ revisionOf: () => undefined }), `${LOCAL_REVISION_PREFIX}ins-p0`);
    fireEvent.click(screen.getByText("新"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("maps page revisions to summary entries, preferring the same paragraph", () => {
    const other = { ...REV, key: "rev2", paragraphId: "p9", blockId: "p9" };
    expect(findRevisionOnPage([other, REV], "7", "ins", "p0")?.key).toBe("rev1");
    expect(findRevisionOnPage([other], "7", "ins", "p0")?.key).toBe("rev2");
    expect(findRevisionOnPage([REV], "7", "del", "p0")).toBeUndefined();
    expect(findRevisionOnPage([REV], `${LOCAL_REVISION_PREFIX}7`, null, null)).toBeUndefined();
  });
});
