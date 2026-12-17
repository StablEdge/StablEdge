import { describe, expect, it } from "vitest";
import { APP_BASE_MIN_WIDTH } from "../../platform/windowMinSize";
import {
  CHAT_PANE_MIN_SIZE,
  CHAT_WORKSPACE_MIN_SIZE_BUFFER,
  CHAT_WORKSPACE_RIGHT_PAD_PX,
  SIDEBAR_COLLAPSED_WIDTH,
  SIDEBAR_EXPANDED_WIDTH,
  chatPaneMinSize,
  chatWorkspaceMinSize,
  visibleLeafFilter,
  type PaneVisibility,
} from "./chatPaneLayout";
import {
  WORKSPACE_SPLIT_DIRECTION,
  collectLeafIds,
  editorLeafId,
  makeWorkspaceLeaf,
  pluginLeafId,
  projectVisibleLayout,
  type WorkspaceNode,
} from "../../stores/workspaceLayoutTree";

const hidden = (over: Partial<PaneVisibility> = {}): PaneVisibility => ({
  file: false,
  conversation: false,
  editor: false,
  terminal: false,
  ...over,
});

const split = (
  direction: (typeof WORKSPACE_SPLIT_DIRECTION)[keyof typeof WORKSPACE_SPLIT_DIRECTION],
  first: WorkspaceNode,
  second: WorkspaceNode,
): WorkspaceNode => ({ type: "split", direction, ratio: 0.5, children: [first, second] });

const file = makeWorkspaceLeaf("file");
const conversation = makeWorkspaceLeaf("conversation");
const editor = makeWorkspaceLeaf(editorLeafId("pane-a"));
const editorB = makeWorkspaceLeaf(editorLeafId("pane-b"));

const threeColumns = split(
  WORKSPACE_SPLIT_DIRECTION.ROW,
  file,
  split(WORKSPACE_SPLIT_DIRECTION.ROW, conversation, editor),
);

describe("visibleLeafFilter", () => {
  it("隐藏某类工作区时，它的叶子全部被剪掉", () => {
    const keepAll = visibleLeafFilter(hidden());
    expect(collectLeafIds(threeColumns).filter(keepAll)).toEqual([
      "file",
      "conversation",
      editorLeafId("pane-a"),
    ]);
    expect(collectLeafIds(threeColumns).filter(visibleLeafFilter(hidden({ file: true })))).toEqual([
      "conversation",
      editorLeafId("pane-a"),
    ]);
  });

  it("隐藏编辑工作区会同时剪掉它散落在各处的所有分屏", () => {
    const root = split(
      WORKSPACE_SPLIT_DIRECTION.ROW,
      split(WORKSPACE_SPLIT_DIRECTION.COLUMN, file, editorB),
      split(WORKSPACE_SPLIT_DIRECTION.ROW, conversation, editor),
    );
    expect(collectLeafIds(root).filter(visibleLeafFilter(hidden({ editor: true })))).toEqual([
      "file",
      "conversation",
    ]);
  });

  it("认不出来的叶子一律不渲染", () => {
    expect(visibleLeafFilter(hidden())("nope")).toBe(false);
  });

  it("插件那一块只要挂在树上就渲染", () => {
    const plugin = pluginLeafId("demo", "main");
    const root = split(
      WORKSPACE_SPLIT_DIRECTION.ROW,
      split(WORKSPACE_SPLIT_DIRECTION.ROW, file, makeWorkspaceLeaf(plugin)),
      split(WORKSPACE_SPLIT_DIRECTION.ROW, conversation, editor),
    );
    const keep = visibleLeafFilter(hidden());
    expect(collectLeafIds(root).filter(keep)).toEqual([
      "file",
      plugin,
      "conversation",
      editorLeafId("pane-a"),
    ]);
  });
});

describe("chatPaneMinSize", () => {
  it("每个编辑器分屏各自按编辑工作区的下限计算", () => {
    expect(chatPaneMinSize(editorLeafId("pane-a"))).toEqual(CHAT_PANE_MIN_SIZE.editor);
    expect(chatPaneMinSize("file")).toEqual(CHAT_PANE_MIN_SIZE.file);
  });
});

describe("chatWorkspaceMinSize", () => {
  const overhead = (sidebarOpen: boolean) =>
    (sidebarOpen ? SIDEBAR_EXPANDED_WIDTH : SIDEBAR_COLLAPSED_WIDTH) +
    CHAT_WORKSPACE_RIGHT_PAD_PX +
    CHAT_WORKSPACE_MIN_SIZE_BUFFER;

  it("横排三栏时宽度为三者最小宽之和加上侧栏与留白", () => {
    const expected =
      CHAT_PANE_MIN_SIZE.file.width +
      CHAT_PANE_MIN_SIZE.conversation.width +
      CHAT_PANE_MIN_SIZE.editor.width +
      overhead(true);
    expect(chatWorkspaceMinSize(true, threeColumns).width).toBe(Math.ceil(expected));
  });

  it("同样三栏改成竖排后对宽度的要求大幅下降、对高度的要求上升", () => {
    const column = split(
      WORKSPACE_SPLIT_DIRECTION.COLUMN,
      file,
      split(WORKSPACE_SPLIT_DIRECTION.COLUMN, conversation, editor),
    );
    expect(chatWorkspaceMinSize(true, column).width).toBeLessThan(
      chatWorkspaceMinSize(true, threeColumns).width,
    );
    expect(chatWorkspaceMinSize(true, column).height).toBeGreaterThan(
      chatWorkspaceMinSize(true, threeColumns).height,
    );
  });

  it("把第二个编辑器分屏叠在文件树下方，窗口最小宽不变、最小高变高", () => {
    const stacked = split(
      WORKSPACE_SPLIT_DIRECTION.ROW,
      split(WORKSPACE_SPLIT_DIRECTION.COLUMN, file, editorB),
      split(WORKSPACE_SPLIT_DIRECTION.ROW, conversation, editor),
    );
    // 文件树比编辑器窄，叠在它下面的分屏撑宽了左列，但整体仍是三列之和。
    expect(chatWorkspaceMinSize(true, stacked).width).toBe(
      Math.ceil(
        CHAT_PANE_MIN_SIZE.editor.width * 2 +
          CHAT_PANE_MIN_SIZE.conversation.width +
          overhead(true),
      ),
    );
    expect(chatWorkspaceMinSize(true, stacked).height).toBeGreaterThan(
      chatWorkspaceMinSize(true, threeColumns).height,
    );
  });

  it("侧栏收起时省下展开与收起态的宽度差", () => {
    const root = split(WORKSPACE_SPLIT_DIRECTION.ROW, file, conversation);
    expect(chatWorkspaceMinSize(true, root).width - chatWorkspaceMinSize(false, root).width).toBe(
      SIDEBAR_EXPANDED_WIDTH - SIDEBAR_COLLAPSED_WIDTH,
    );
  });

  it("隐藏到只剩对话区时不高于应用基础最小宽度", () => {
    expect(chatWorkspaceMinSize(true, conversation).width).toBeLessThan(APP_BASE_MIN_WIDTH);
  });

  it("没有可见栏时只剩侧栏与留白", () => {
    expect(chatWorkspaceMinSize(false, null).width).toBe(Math.ceil(overhead(false)));
  });

  it("剪枝后的渲染树直接可用于测量（隐藏一栏即不再计入）", () => {
    const visible = projectVisibleLayout(threeColumns, visibleLeafFilter(hidden({ file: true })));
    expect(chatWorkspaceMinSize(true, visible).width).toBe(
      Math.ceil(
        CHAT_PANE_MIN_SIZE.conversation.width + CHAT_PANE_MIN_SIZE.editor.width + overhead(true),
      ),
    );
  });
});
