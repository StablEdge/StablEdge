/**
 * Excel 右键菜单的「引用到对话」（用户 11-22 反馈，补齐 Word / PPT 已有的同名项）：真实菜单 + 真实浮条。
 * 菜单项紧跟「复制引用」，顺序同浮条；点了不建标注（不调 session.add），走浮条同一条写入输入框的路，
 * 写进去的 office 引用带表名与区域定位；多个对话分屏时先选写进哪一个。
 */
import type { MouseEvent as ReactMouseEvent } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OfficeReference } from "../../../entities/chat";
import { useChatStore } from "../../../stores/chatStore";
import { useComposerInsertRegistry } from "../../chat/composerInsert";
import type { ComposerContent } from "../../chat/composerContent";
import { XLSX_CONTEXT_MENU_TEST_ID } from "../tools/XlsxContextMenu";
import {
  useXlsxGridSelectionToolbar,
  type XlsxGridSettledSelection,
} from "./useXlsxGridSelectionToolbar";

const insertIntoComposer = vi.hoisted(() =>
  vi.fn((_threadId: string, _content: ComposerContent) => true),
);
const addSpy = vi.hoisted(() => vi.fn());

vi.mock("../../chat/composerInsert", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../chat/composerInsert")>()),
  insertIntoComposer: (threadId: string, content: ComposerContent) =>
    insertIntoComposer(threadId, content),
}));
vi.mock("./xlsxSelectionRect", () => ({
  xlsxSelectionRect: () => ({ top: 10, bottom: 30, left: 5, right: 80 }),
}));
vi.mock("./xlsxClipboardRef", () => ({ copyXlsxSelection: vi.fn(() => true) }));
/** 真实的标注清单，add 外面包一层探针。 */
vi.mock("../../editor/selection-toolbar/useEditorAnnotationSession", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../editor/selection-toolbar/useEditorAnnotationSession")
    >();
  const { useMemo } = await import("react");
  return {
    useEditorAnnotationSession: (docKey: string) => {
      const session = actual.useEditorAnnotationSession(docKey);
      return useMemo(
        () => ({
          ...session,
          add: (entry: Parameters<typeof session.add>[0]) => {
            addSpy(entry);
            return session.add(entry);
          },
        }),
        [session],
      );
    },
  };
});

const PATH = "C:/w/book.xlsx";
const RANGE = { minRow: 1, maxRow: 3, minCol: 1, maxCol: 2 };
const REF: OfficeReference = {
  id: "ref-xlsx",
  kind: "xlsx",
  path: PATH,
  pathMode: "absolute",
  fileName: "book.xlsx",
  label: "Sheet1!B2:C4",
  locator: {
    kind: "xlsx",
    sheetId: "s1",
    sheetName: "Sheet1",
    mode: "range",
    startRow: 2,
    startCol: 2,
    endRow: 4,
    endCol: 3,
  },
  text: "a\tb",
  truncated: false,
};
const EXPECTED_MENU = [
  "office.xlsxTools.menu.copyRef",
  "office.reference.toChat",
  "selectionToolbar.annotate",
  "selectionToolbar.annotateToChat",
  "selectionToolbar.annotateNewChat",
];

let hook: ReturnType<typeof useXlsxGridSelectionToolbar> | null = null;

function Harness() {
  hook = useXlsxGridSelectionToolbar(PATH, "s1");
  return (
    <>
      <span data-testid="count">{hook.gridProps.annotations.length}</span>
      {hook.toolbar}
      {hook.menu}
    </>
  );
}

function setPanes(threadIds: string[]) {
  useChatStore.setState({
    chatGroups: threadIds.map((id, index) => ({ id: `g${index}`, tabIds: [id], activeId: id })),
    focusedChatGroupId: "g0",
    activeThreadId: threadIds[0] ?? null,
    openTabIds: threadIds.slice(0, 1),
  });
  useComposerInsertRegistry.setState({
    ids: Object.fromEntries(threadIds.map((id) => [id, true as const])),
  });
}

/** 在网格上右键（单格选区也能弹），返回菜单里各项的文案（测试里 t 原样返回 key）。 */
function openMenu(): HTMLElement[] {
  const grid = document.createElement("div");
  const read = (): XlsxGridSettledSelection => ({
    sheetId: "s1",
    range: RANGE,
    text: "a\tb",
    ref: REF,
    grid,
  });
  const event = {
    target: grid,
    clientX: 40,
    clientY: 60,
    preventDefault: vi.fn(),
  } as unknown as ReactMouseEvent;
  act(() => hook!.gridProps.selectionEvents.onMenu(event, read));
  return within(screen.getByTestId(XLSX_CONTEXT_MENU_TEST_ID)).getAllByRole("menuitem");
}

/** 菜单项在菜单关掉后的下一个宏任务里执行。 */
function clickAndFlush(item: HTMLElement) {
  fireEvent.click(item);
  act(() => {
    vi.runAllTimers();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  insertIntoComposer.mockClear();
  addSpy.mockClear();
  hook = null;
  setPanes(["focused-thread"]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Excel context menu: reference in chat", () => {
  it("lists the item right after copy, in the floating toolbar's order", () => {
    render(<Harness />);
    const items = openMenu();
    expect(items.map((item) => item.textContent)).toEqual(EXPECTED_MENU);
  });

  it("writes the range reference into the chat input without creating an annotation", () => {
    render(<Harness />);
    const items = openMenu();
    clickAndFlush(items[1]!);

    expect(addSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("count")).toHaveTextContent("0");
    expect(insertIntoComposer).toHaveBeenCalledTimes(1);
    expect(insertIntoComposer).toHaveBeenCalledWith("focused-thread", [
      {
        kind: "officeRef",
        ref: expect.objectContaining({
          locator: expect.objectContaining({
            kind: "xlsx",
            sheetName: "Sheet1",
            startRow: 2,
            startCol: 2,
            endRow: 4,
            endCol: 3,
          }),
        }),
      },
    ]);
  });

  it("asks which pane first when several conversations are open", () => {
    setPanes(["left-thread", "right-thread"]);
    render(<Harness />);
    clickAndFlush(openMenu()[1]!);

    expect(insertIntoComposer).not.toHaveBeenCalled();
    expect(screen.getByTestId("composer-target-choices")).toBeInTheDocument();
    fireEvent.click(screen.getByText("2"));
    expect(insertIntoComposer).toHaveBeenCalledWith("right-thread", [
      { kind: "officeRef", ref: REF },
    ]);
    expect(addSpy).not.toHaveBeenCalled();
  });

  it("is greyed out when no conversation pane can take it", () => {
    setPanes([]);
    render(<Harness />);
    expect(openMenu()[1]).toBeDisabled();
  });
});
