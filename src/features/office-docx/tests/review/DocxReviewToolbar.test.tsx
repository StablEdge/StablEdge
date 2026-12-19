import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DocxRevision } from "../../../../generated/commands";
import { useAuthStore } from "../../../../stores/authStore";
import { DOCX_REVIEW_VIEW } from "../../constants";
import type { DocxReviewEditing } from "../../ui/review/docxReviewContext";
import { DocxReviewToolbar, type DocxHistoryControls } from "../../ui/review/DocxReviewToolbar";
import { commentTargetOfSelection } from "../../ui/review/docxSelectionTarget";
import {
  DOCX_REVIEW_NOTICE_TONE,
  type DocxReviewNotice,
} from "../../ui/review/useDocxReviewActions";
import {
  normalizeRevisionAuthor,
  useDocxRevisionAuthor,
  useDocxRevisionAuthorStore,
} from "../../ui/review/useDocxRevisionAuthor";

vi.mock("react-i18next", () => {
  const t = (key: string, options?: object) =>
    options ? `${key}:${JSON.stringify(options)}` : key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

const os = vi.hoisted(() => ({ mac: false }));
vi.mock("../../../../platform/os", () => ({ isMacOS: () => os.mac }));

const pendingTarget = vi.hoisted(() => ({ change: undefined as unknown }));
vi.mock("../../../editor/pending-edits/usePendingEditTarget", () => ({
  usePendingEditTarget: () => pendingTarget,
}));

const REV_A: DocxRevision = {
  key: "rev1",
  kind: "ins",
  id: "1",
  author: "张三",
  paragraphId: "p0",
};
const REV_B: DocxRevision = {
  key: "rev2",
  kind: "del",
  id: "2",
  author: "李四",
  paragraphId: "p1",
};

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

function renderToolbar(
  props: {
    editing?: DocxReviewEditing;
    revisions?: DocxRevision[];
    notice?: DocxReviewNotice | null;
    onRevisionModeChange?: (next: boolean) => void;
    onAuthorChange?: (name: string) => void;
    history?: DocxHistoryControls;
  } = {},
) {
  const editing = props.editing ?? editingMock();
  render(
    <DocxReviewToolbar
      path="C:/w/a.docx"
      view={DOCX_REVIEW_VIEW.MARKUP}
      revisions={props.revisions ?? []}
      editing={editing}
      onRevisionModeChange={props.onRevisionModeChange ?? vi.fn()}
      defaultAuthor="默认名"
      onAuthorChange={props.onAuthorChange ?? vi.fn()}
      notice={props.notice ?? null}
      scrollRootRef={{ current: document.body }}
      history={props.history}
    />,
  );
  return editing;
}

beforeEach(() => {
  os.mac = false;
  pendingTarget.change = undefined;
  useDocxRevisionAuthorStore.setState({ override: null });
});

describe("review toolbar", () => {
  it("toggles revision mode with the switch", () => {
    const onRevisionModeChange = vi.fn();
    renderToolbar({ onRevisionModeChange });
    fireEvent.click(screen.getByRole("switch"));
    expect(onRevisionModeChange).toHaveBeenCalledWith(true);
  });

  it("hides navigation and bulk actions when there are no revisions", () => {
    renderToolbar();
    expect(screen.queryByLabelText("office.docx.review.nextRevision")).toBeNull();
    expect(screen.queryByText("office.docx.review.acceptAll")).toBeNull();
  });

  it("navigates revisions and accepts / rejects the current one", () => {
    const editing = renderToolbar({ revisions: [REV_A, REV_B] });
    expect(screen.queryByText("office.docx.review.accept")).toBeNull();

    fireEvent.click(screen.getByLabelText("office.docx.review.nextRevision"));
    expect(screen.getByText(/revisionPosition.*"index":1/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("office.docx.review.accept"));
    expect(editing.run).toHaveBeenLastCalledWith({ kind: "accept", revision: REV_A });

    fireEvent.click(screen.getByLabelText("office.docx.review.nextRevision"));
    fireEvent.click(screen.getByText("office.docx.review.reject"));
    expect(editing.run).toHaveBeenLastCalledWith({ kind: "reject", revision: REV_B });

    fireEvent.click(screen.getByLabelText("office.docx.review.previousRevision"));
    expect(screen.getByText(/revisionPosition.*"index":1/)).toBeInTheDocument();
  });

  it.each([
    ["office.docx.review.acceptAll", "acceptAll"],
    ["office.docx.review.rejectAll", "rejectAll"],
  ])("confirms %s before writing", (label, kind) => {
    const editing = renderToolbar({ revisions: [REV_A] });
    fireEvent.click(screen.getByText(label));
    fireEvent.click(screen.getByText("files.menu.cancel"));
    expect(editing.run).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText(label));
    const buttons = screen.getAllByText(label);
    fireEvent.click(buttons[buttons.length - 1]!);
    expect(editing.run).toHaveBeenCalledWith({ kind });
  });

  it("redo / undo tooltips on Windows keep the original keys", () => {
    const history: DocxHistoryControls = {
      canUndo: true,
      canRedo: true,
      undo: vi.fn(async () => true),
      redo: vi.fn(async () => true),
    };
    renderToolbar({ history });
    expect(screen.getByText("office.docx.history.redo").closest("button")).toHaveAttribute(
      "title",
      "office.docx.history.redoTitle",
    );
    expect(screen.getByText("office.docx.history.undo").closest("button")).toHaveAttribute(
      "title",
      "office.docx.history.undoTitle",
    );
  });

  it("redo tooltip on macOS", () => {
    os.mac = true;
    renderToolbar({
      history: {
        canUndo: true,
        canRedo: true,
        undo: vi.fn(async () => true),
        redo: vi.fn(async () => true),
      },
    });
    expect(screen.getByText("office.docx.history.redo").closest("button")).toHaveAttribute(
      "title",
      "office.docx.history.redoTitleMac",
    );
  });

  it("shows the conversation conflict hint and write notices", () => {
    pendingTarget.change = { path: "C:/w/a.docx" };
    renderToolbar({
      notice: { tone: DOCX_REVIEW_NOTICE_TONE.ERROR, text: "office.docx.review.errorConflict" },
    });
    expect(screen.getByText("office.docx.review.agentConflict")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("office.docx.review.errorConflict");
  });

  it("edits the revision author in place; names stay text", () => {
    const onAuthorChange = vi.fn();
    const editing = editingMock({ author: "<img src=x onerror=alert(1)>" });
    const { container } = render(
      <DocxReviewToolbar
        path="C:/w/a.docx"
        view={DOCX_REVIEW_VIEW.MARKUP}
        revisions={[]}
        editing={editing}
        onRevisionModeChange={vi.fn()}
        defaultAuthor="默认名"
        onAuthorChange={onAuthorChange}
        notice={{ tone: DOCX_REVIEW_NOTICE_TONE.SUCCESS, text: "office.docx.review.writtenNotice" }}
        scrollRootRef={{ current: null }}
      />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("office.docx.review.writtenNotice");

    fireEvent.click(screen.getByText(/authorLabel/));
    const input = screen.getByLabelText("office.docx.review.authorInput");
    fireEvent.change(input, { target: { value: "  新名字 " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onAuthorChange).toHaveBeenCalledWith("  新名字 ");
  });
});

describe("revision author", () => {
  const profile = (nickname: string, realName: string) => ({ nickname, realName, avatarUrl: "" });

  it("defaults to the login display name and falls back to unknown author", () => {
    // Q-315：真名 > 昵称 > 用户名。
    act(() => useAuthStore.setState({ profile: profile("小王", "王某"), username: "wang" }));
    const { result, rerender } = renderHook(() => useDocxRevisionAuthor());
    expect(result.current.author).toBe("王某");

    act(() => useAuthStore.setState({ profile: profile("小王", ""), username: "wang" }));
    rerender();
    expect(result.current.author).toBe("小王");

    act(() => useAuthStore.setState({ profile: profile("", ""), username: "wang" }));
    rerender();
    expect(result.current.author).toBe("wang");

    act(() => useAuthStore.setState({ profile: profile("", ""), username: "" }));
    rerender();
    expect(result.current.author).toBe("office.docx.review.unknownAuthor");
  });

  it("overrides for this run only and resets on blank", () => {
    act(() => useAuthStore.setState({ profile: profile("小王", ""), username: "wang" }));
    const { result } = renderHook(() => useDocxRevisionAuthor());
    act(() => result.current.setAuthor("  审阅人 "));
    expect(result.current.author).toBe("审阅人");
    act(() => result.current.setAuthor("   "));
    expect(result.current.author).toBe("小王");
    expect(normalizeRevisionAuthor("x".repeat(100))).toHaveLength(64);
  });
});

describe("new comment selection target", () => {
  function mount() {
    document.body.innerHTML = `
      <div data-docx-page="">
        <p data-docx-block-id="p3"><span data-docx-numbering="">1.</span><span>甲</span><del data-docx-deleted="">旧</del><span>乙<span data-docx-tab=""></span>丙</span></p>
        <p data-docx-block-id="p4"><span>别段</span></p>
      </div>`;
    const p = document.querySelector<HTMLElement>('[data-docx-block-id="p3"]')!;
    const texts = Array.from(p.querySelectorAll("span, del"))
      .flatMap((el) => Array.from(el.childNodes))
      .filter((node) => node.nodeType === Node.TEXT_NODE);
    return { p, texts };
  }

  function select(startNode: Node, startOffset: number, endNode: Node, endOffset: number) {
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return selection;
  }

  it("maps the selection to final-text offsets (skips numbering and deleted text, tab counts 1)", () => {
    const { texts } = mount();
    const [, , deleted, yi, bing] = texts; // 1. / 甲 / 旧 / 乙 / 丙
    expect(commentTargetOfSelection(select(yi!, 0, bing!, 1))).toEqual({
      paragraphId: "p3",
      start: 1,
      end: 4,
      quote: "乙\t丙",
    });
    expect(commentTargetOfSelection(select(deleted!, 0, yi!, 1))).toMatchObject({
      start: 1,
      end: 2,
    });
  });

  it("rejects collapsed, cross-paragraph and editing selections", () => {
    const { p, texts } = mount();
    const other = document.querySelector('[data-docx-block-id="p4"] span')!.firstChild!;
    expect(commentTargetOfSelection(select(texts[1]!, 0, texts[1]!, 0))).toBeNull();
    expect(commentTargetOfSelection(select(texts[1]!, 0, other, 1))).toBeNull();
    p.setAttribute("contenteditable", "true");
    expect(commentTargetOfSelection(select(texts[1]!, 0, texts[1]!, 1))).toBeNull();
  });
});
