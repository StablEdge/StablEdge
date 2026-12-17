/**
 * PPT / Word / Excel 三处选区浮条（用户 11-22 反馈）：三个编辑器都接同一个共用浮条；按钮顺序为
 * 复制｜引用到对话｜标注｜标注并引用｜标注并新建对话；「引用到对话」不建标注，直接把带定位的 office
 * 引用写进当前对话输入框，定位和「标注并引用」那条路一模一样。
 */
import { useMemo, useState, type ReactElement } from "react";
import type { TFunction } from "i18next";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OfficeReference, OfficeReferenceLocator } from "../../../entities/chat";
import { useChatStore } from "../../../stores/chatStore";
import { NO_SELECTION } from "../../../components/editor/office/pptx/editing/pptxSelection";
import { useComposerInsertRegistry } from "../../chat/composerInsert";
import type { ComposerContent } from "../../chat/composerContent";
import { useDocxSelectionToolbar } from "../../office-docx/selection/useDocxSelectionToolbar";
import type { DocxSelectionController } from "../../office-docx/selection/docxSelectionTypes";
import { usePptxSelectionToolbar } from "../../office-pptx/selection-toolbar/usePptxSelectionToolbar";
import { useXlsxGridSelectionToolbar } from "../../office-xlsx/annotate/useXlsxGridSelectionToolbar";
import { EditorSelectionToolbar } from "./EditorSelectionToolbar";
import type { EditorAnnotation, EditorSelectionSnapshot } from "./selectionToolbarTypes";
import { useEditorAnnotationSession } from "./useEditorAnnotationSession";

const insertIntoComposer = vi.fn((_threadId: string, _content: ComposerContent) => true);

vi.mock("../../chat/composerInsert", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../chat/composerInsert")>()),
  insertIntoComposer: (threadId: string, content: ComposerContent) =>
    insertIntoComposer(threadId, content),
}));
vi.mock("../../side-ask/sideAsk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../side-ask/sideAsk")>()),
  askContentInSidePane: () => true,
  useCanSplitAside: () => true,
}));

const TOOLBAR = "editor-selection-toolbar";
const RECT = { top: 10, bottom: 26, left: 10, right: 50 };
const THREAD = "focused-thread";
const EXPECTED_ORDER = [
  "editor-selection-copy",
  "editor-selection-quote-to-chat",
  "editor-selection-annotate",
  "editor-selection-annotate-to-chat",
  "editor-selection-annotate-new-chat",
];

function officeRef(
  kind: OfficeReference["kind"],
  locator: OfficeReferenceLocator,
  label: string,
): OfficeReference {
  return {
    id: `ref-${kind}`,
    kind,
    path: `C:/w/a.${kind}`,
    pathMode: "workspace_relative",
    fileName: `a.${kind}`,
    label,
    locator,
    text: "selected text",
    truncated: false,
  };
}

/** 三个编辑器各自生成的典型引用：PPT 页 + 对象、Word 段落区间、Excel 表 + 区域。 */
const EDITORS = [
  {
    name: "pptx",
    ref: officeRef("pptx", { kind: "pptx", slideIndex: 2, shapeIds: ["4", "7"] }, "Slide 3"),
  },
  {
    name: "docx",
    ref: officeRef(
      "docx",
      { kind: "docx", startBlock: 3, endBlock: 5, startBlockId: "p3", endBlockId: "p5" },
      "Paragraphs 4-6",
    ),
  },
  {
    name: "xlsx",
    ref: officeRef(
      "xlsx",
      {
        kind: "xlsx",
        sheetId: "s1",
        sheetName: "Sheet1",
        mode: "range",
        startRow: 0,
        startCol: 0,
        endRow: 3,
        endCol: 2,
      },
      "Sheet1!A1:C4",
    ),
  },
] as const;

const addSpy = vi.fn();
let select: (next: EditorSelectionSnapshot<string> | null) => void = () => undefined;

/** 真实的共用浮条 + 真实的标注清单；add 包一层探针，看有没有建标注。 */
function Harness({ path }: { path: string }) {
  const [selection, setSelection] = useState<EditorSelectionSnapshot<string> | null>(null);
  select = (next) => act(() => setSelection(next));
  const base = useEditorAnnotationSession<string>(path);
  const session = useMemo(
    () => ({
      ...base,
      add: (entry: Omit<EditorAnnotation<string>, "id">) => {
        addSpy(entry);
        return base.add(entry);
      },
    }),
    [base],
  );
  return (
    <>
      <span data-testid="count">{session.annotations.length}</span>
      <EditorSelectionToolbar selection={selection} session={session} copy={() => true} />
    </>
  );
}

function buttonOrder(): (string | undefined)[] {
  const buttons = screen.getByTestId(TOOLBAR).querySelectorAll("button");
  return Array.from(buttons).map((button) => button.dataset.testid);
}

beforeEach(() => {
  insertIntoComposer.mockClear();
  addSpy.mockClear();
  useChatStore.setState({
    chatGroups: [{ id: "g0", tabIds: [THREAD], activeId: THREAD }],
    focusedChatGroupId: "g0",
    activeThreadId: THREAD,
    openTabIds: [THREAD],
  });
  useComposerInsertRegistry.setState({ ids: { [THREAD]: true } });
});

describe("three Office editors share one selection toolbar", () => {
  it("PPT, Word and Excel all mount the shared EditorSelectionToolbar", () => {
    const t = ((key: string) => key) as unknown as TFunction;
    const pptx = renderHook(() =>
      usePptxSelectionToolbar({
        enabled: true,
        source: { path: "C:/w/a.pptx", workspaceRoot: null, t },
        canvasRef: { current: null },
        scrollRootRef: { current: null },
        slide: undefined,
        items: [],
        selectedItems: [],
        selection: NO_SELECTION,
        onSelect: vi.fn(),
      }),
    );
    const overlays = pptx.result.current.overlays as ReactElement<{ children: ReactElement[] }>;
    expect(overlays.props.children[0]?.type).toBe(EditorSelectionToolbar);

    const controller: DocxSelectionController = {
      get: () => null,
      set: () => null,
      clear: vi.fn(),
      subscribe: () => () => undefined,
    };
    const docx = renderHook(() =>
      useDocxSelectionToolbar({
        path: "C:/w/a.docx",
        model: null,
        controller,
        clipboard: { path: "C:/w/a.docx", workspaceRoot: null, wireIdOf: () => null },
        scrollRootRef: { current: null },
      }),
    );
    expect(docx.result.current.toolbar.type).toBe(EditorSelectionToolbar);

    const xlsx = renderHook(() => useXlsxGridSelectionToolbar("C:/w/a.xlsx", "s1"));
    expect(xlsx.result.current.toolbar.type).toBe(EditorSelectionToolbar);
  });
});

describe.each(EDITORS)("$name selection toolbar", ({ name, ref }) => {
  const snap = (anchor: string): EditorSelectionSnapshot<string> => ({
    rect: RECT,
    text: "selected text",
    ref,
    anchor,
  });

  it("orders the buttons copy | quote | annotate | annotate+quote | annotate+new chat", () => {
    render(<Harness path={`C:/w/a.${name}`} />);
    select(snap("one"));
    expect(buttonOrder()).toEqual(EXPECTED_ORDER);
  });

  it("quote-to-chat inserts the office reference with its locator and creates no annotation", () => {
    render(<Harness path={`C:/w/a.${name}`} />);
    select(snap("one"));
    fireEvent.click(screen.getByTestId("editor-selection-quote-to-chat"));

    expect(addSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("count")).toHaveTextContent("0");
    expect(insertIntoComposer).toHaveBeenCalledTimes(1);
    const [threadId, content] = insertIntoComposer.mock.calls[0]!;
    expect(threadId).toBe(THREAD);
    expect(content).toEqual([{ kind: "officeRef", ref }]);
    expect(content).toEqual([
      { kind: "officeRef", ref: expect.objectContaining({ locator: ref.locator }) },
    ]);
  });

  it("carries exactly the same reference part as annotate-and-quote", () => {
    render(<Harness path={`C:/w/a.${name}`} />);
    select(snap("one"));
    fireEvent.click(screen.getByTestId("editor-selection-quote-to-chat"));
    const quoted = insertIntoComposer.mock.calls[0]![1];

    select(snap("two"));
    fireEvent.click(screen.getByTestId("editor-selection-annotate-to-chat"));
    fireEvent.click(screen.getByTestId("editor-annotation-submit"));
    expect(addSpy).toHaveBeenCalledTimes(1);
    const annotated = insertIntoComposer.mock.calls[1]![1];
    expect(annotated).toEqual(quoted);
  });
});
