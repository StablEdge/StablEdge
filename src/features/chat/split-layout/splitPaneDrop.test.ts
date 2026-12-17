// @vitest-environment jsdom
/**
 * 分屏拖放落点回归（用户 11-18 报「先悬停哪栏就锁在哪栏」）：左右两栏，拖拽先经过 A 栏
 * 输入框、再移到 B 栏松手，必须落在 B，且 A 的高亮撤掉。每类拖拽源各一条：文件树、产物、
 * 侧栏对话、编辑器标签、对话标签。拖拽走真实的 localFileDrag / contextReferenceDrag /
 * 标签落点，只替换 elementFromPoint 命中。A 是聚焦栏，旧实现会把两次悬停都判给它。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOCAL_FILE_DROPZONE_ATTR,
  deliverPathsToChat,
  registerChatDropTarget,
  startLocalFileDrag,
} from "../../../platform/localFileDrag";
import { startContextReferenceDrag } from "../../../platform/contextReferenceDrag";
import { onTabDragEnd, onTabDragMove, onTabDrop } from "../../../components/editor/tabDropZone";
import {
  chatReferenceFromConversationTab,
  onConversationTabDragEnd,
  onConversationTabDragMove,
  onConversationTabDrop,
} from "../tab-drag/conversationTabChatDrop";

const editorTab = vi.hoisted(() => ({
  id: "editor-tab-notes",
  kind: "file",
  path: "D:/work/notes.md",
}));
vi.mock("../../../stores/editorStore", () => ({
  useEditorStore: { getState: () => ({ tabs: [editorTab], tabPaneId: {} }) },
}));

type Point = { x: number; y: number };
const SPLIT_X = 200;
const START: Point = { x: 10, y: 10 };
const IN_A: Point = { x: 50, y: 60 };
const IN_B: Point = { x: 300, y: 60 };
const OUTSIDE: Point = { x: -40, y: -40 };
const ARTIFACT_PATH = "D:/managed/thread/out/report.html";
const FILE_PATH = "D:/work/src/main.ts";

function pane(primary: boolean) {
  const region = document.createElement("div");
  const zone = document.createElement("div");
  zone.setAttribute(LOCAL_FILE_DROPZONE_ATTR, "");
  region.appendChild(zone);
  document.body.appendChild(region);
  const target = {
    onDrop: vi.fn(),
    onDropReferences: vi.fn(),
    setActive: vi.fn(),
    region,
    primary,
  };
  return { zone, target };
}

function pointer(type: string, point: Point) {
  window.dispatchEvent(new MouseEvent(type, { clientX: point.x, clientY: point.y }));
}

const originalElementFromPoint = document.elementFromPoint;
const cleanups: Array<() => void> = [];
let a: ReturnType<typeof pane>;
let b: ReturnType<typeof pane>;

beforeEach(() => {
  a = pane(true);
  b = pane(false);
  cleanups.push(registerChatDropTarget(a.target), registerChatDropTarget(b.target));
  document.elementFromPoint = vi.fn((x: number) => (x < SPLIT_X ? a.zone : b.zone));
});

afterEach(() => {
  cleanups.splice(0).forEach((fn) => fn());
  document.elementFromPoint = originalElementFromPoint;
  document.body.innerHTML = "";
});

/** 指针拖拽源：起点 → A → B → 在 B 松手；途中核对高亮跟着指针走。 */
function dragThroughAToB() {
  pointer("pointermove", IN_A);
  expect(a.target.setActive).toHaveBeenLastCalledWith(true);
  expect(b.target.setActive).not.toHaveBeenCalledWith(true);
  pointer("pointermove", IN_B);
  expect(a.target.setActive).toHaveBeenLastCalledWith(false);
  expect(b.target.setActive).toHaveBeenLastCalledWith(true);
  pointer("pointerup", IN_B);
}

describe("分屏：拖拽经过 A 再到 B 松手，落在 B", () => {
  it("文件树拖拽", () => {
    startLocalFileDrag([FILE_PATH], START.x, START.y);
    dragThroughAToB();
    expect(b.target.onDrop).toHaveBeenCalledWith([FILE_PATH]);
    expect(a.target.onDrop).not.toHaveBeenCalled();
  });

  it("产物拖拽", () => {
    startLocalFileDrag([ARTIFACT_PATH], START.x, START.y, { label: "report.html" });
    dragThroughAToB();
    expect(b.target.onDrop).toHaveBeenCalledWith([ARTIFACT_PATH]);
    expect(a.target.onDrop).not.toHaveBeenCalled();
  });

  it("侧栏对话拖拽", () => {
    const ref = chatReferenceFromConversationTab("thread-summon", "召唤产物请求");
    if (!ref) throw new Error("reference not built");
    startContextReferenceDrag([ref], START.x, START.y);
    dragThroughAToB();
    expect(b.target.onDropReferences).toHaveBeenCalledWith([ref]);
    expect(a.target.onDropReferences).not.toHaveBeenCalled();
  });

  it("编辑器标签拖拽", () => {
    onTabDragMove(editorTab.id, IN_A.x, IN_A.y);
    expect(a.target.setActive).toHaveBeenLastCalledWith(true);
    onTabDragMove(editorTab.id, IN_B.x, IN_B.y);
    expect(a.target.setActive).toHaveBeenLastCalledWith(false);
    expect(b.target.setActive).toHaveBeenLastCalledWith(true);
    expect(onTabDrop(editorTab.id, IN_B.x, IN_B.y)).toBe(true);
    onTabDragEnd();
    expect(b.target.onDrop).toHaveBeenCalledWith([editorTab.path]);
    expect(a.target.onDrop).not.toHaveBeenCalled();
  });

  it("对话标签拖拽", () => {
    onConversationTabDragMove(IN_A.x, IN_A.y);
    expect(a.target.setActive).toHaveBeenLastCalledWith(true);
    onConversationTabDragMove(IN_B.x, IN_B.y);
    expect(a.target.setActive).toHaveBeenLastCalledWith(false);
    expect(b.target.setActive).toHaveBeenLastCalledWith(true);
    expect(onConversationTabDrop("thread-other", "另一个对话", IN_B.x, IN_B.y)).toBe(true);
    onConversationTabDragEnd();
    expect(b.target.onDropReferences).toHaveBeenCalledWith([
      expect.objectContaining({ kind: "conversation", target: "thread-other" }),
    ]);
    expect(a.target.onDropReferences).not.toHaveBeenCalled();
  });
});

describe("分屏：取消与默认目标", () => {
  it("拖拽中按 Esc 撤掉高亮，本次松手不落；松手后下一次拖拽恢复", async () => {
    startLocalFileDrag([FILE_PATH], START.x, START.y);
    pointer("pointermove", IN_A);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(a.target.setActive).toHaveBeenLastCalledWith(false);
    pointer("pointermove", IN_B);
    expect(b.target.setActive).not.toHaveBeenCalledWith(true);
    pointer("pointerup", IN_B);
    expect(b.target.onDrop).not.toHaveBeenCalled();

    await new Promise((resolve) => setTimeout(resolve));
    startLocalFileDrag([FILE_PATH], START.x, START.y);
    dragThroughAToB();
    expect(b.target.onDrop).toHaveBeenCalledWith([FILE_PATH]);
  });

  it("指针移出窗口时撤掉高亮，在窗外松手不落", () => {
    startLocalFileDrag([FILE_PATH], START.x, START.y);
    pointer("pointermove", IN_A);
    document.elementFromPoint = vi.fn(() => null);
    pointer("pointermove", OUTSIDE);
    expect(a.target.setActive).toHaveBeenLastCalledWith(false);
    pointer("pointerup", OUTSIDE);
    expect(a.target.onDrop).not.toHaveBeenCalled();
    expect(b.target.onDrop).not.toHaveBeenCalled();
  });

  it("窗口失焦时撤掉高亮", () => {
    startLocalFileDrag([FILE_PATH], START.x, START.y);
    pointer("pointermove", IN_A);
    window.dispatchEvent(new Event("blur"));
    expect(a.target.setActive).toHaveBeenLastCalledWith(false);
    document.elementFromPoint = vi.fn(() => null);
    pointer("pointerup", OUTSIDE);
  });

  it("没有落点的投递（右键「添加到对话」）交给聚焦栏", () => {
    expect(deliverPathsToChat([FILE_PATH])).toBe(true);
    expect(a.target.onDrop).toHaveBeenCalledWith([FILE_PATH]);
    expect(b.target.onDrop).not.toHaveBeenCalled();
  });
});

describe("单栏行为不变", () => {
  it("只有一栏时，命中输入框即落在这一栏，无落点投递也给它", () => {
    cleanups.splice(0).forEach((fn) => fn());
    const only = pane(true);
    cleanups.push(registerChatDropTarget(only.target));
    document.elementFromPoint = vi.fn(() => only.zone);

    startLocalFileDrag([FILE_PATH], START.x, START.y);
    pointer("pointermove", IN_B);
    expect(only.target.setActive).toHaveBeenLastCalledWith(true);
    pointer("pointerup", IN_B);
    expect(only.target.onDrop).toHaveBeenCalledWith([FILE_PATH]);
    expect(deliverPathsToChat([ARTIFACT_PATH])).toBe(true);
    expect(only.target.onDrop).toHaveBeenLastCalledWith([ARTIFACT_PATH]);
  });
});
