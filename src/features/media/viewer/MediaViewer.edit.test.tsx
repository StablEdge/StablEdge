import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MediaViewer } from "./MediaViewer";
import { pathItem, srcItem } from "./mediaSource";
import { useMediaViewerStore } from "./mediaViewerStore";

const fake = vi.hoisted(() => ({ changes: 0, onEscape: undefined as undefined | (() => void) }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../../i18n", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("./useVideoBlobUrl", () => ({
  useVideoBlobUrl: () => ({ status: "loading", size: null }),
}));
vi.mock("../image-editor/ImageAnnotator", async () => {
  const { useImperativeHandle } = await import("react");
  type Handle = { exportPng: () => Promise<Blob>; hasChanges: () => boolean; reset: () => void };
  function ImageAnnotator(props: { onEscape?: () => void; ref?: import("react").Ref<Handle> }) {
    fake.onEscape = props.onEscape;
    useImperativeHandle(props.ref, () => ({
      exportPng: () => Promise.resolve(new Blob()),
      hasChanges: () => fake.changes > 0,
      reset: () => {},
    }));
    return <div data-testid="fake-annotator" />;
  }
  return { ImageAnnotator };
});

const A = srcItem("data:image/png;base64,AAAA", "a.png");
const B = srcItem("data:image/png;base64,BBBB", "b.png");

function state() {
  return useMediaViewerStore.getState();
}

function openEditing() {
  render(<MediaViewer />);
  act(() => state().show([A, B], 0, "thread-1"));
  fireEvent.click(screen.getByRole("button", { name: "chat:mediaMenu.edit" }));
}

beforeEach(() => {
  fake.changes = 0;
  act(() => state().close());
});

describe("MediaViewer 编辑模式", () => {
  it("工具栏「编辑」进入编辑态，换成编辑工具栏与编辑器", () => {
    openEditing();
    expect(state().editMode).toBe(true);
    expect(screen.getByTestId("media-edit-toolbar")).toBeInTheDocument();
    expect(screen.getByTestId("fake-annotator")).toBeInTheDocument();
    expect(screen.queryByLabelText("mediaViewer.next")).toBeNull();
  });

  it("编辑模式下方向键不切换图片，store 的 next/prev 也被锁住", () => {
    openEditing();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(state().index).toBe(0);
    act(() => state().next());
    expect(state().index).toBe(0);
  });

  it("编辑模式下点遮罩不关闭、右键不弹菜单", () => {
    openEditing();
    const viewer = screen.getByTestId("media-viewer");
    fireEvent.mouseDown(viewer);
    expect(state().items).toHaveLength(2);
    fireEvent.contextMenu(viewer);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("编辑模式下查看器自己的 Esc 不关闭；Esc 交给编辑器，没改动时回到查看态", () => {
    openEditing();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(state().items).toHaveLength(2);
    expect(state().editMode).toBe(true);
    act(() => fake.onEscape?.());
    expect(state().editMode).toBe(false);
    expect(screen.queryByTestId("media-edit-toolbar")).toBeNull();
  });

  it("有改动时关闭先确认，放弃后关闭查看器", () => {
    openEditing();
    fake.changes = 1;
    fireEvent.click(screen.getByRole("button", { name: "mediaViewer.close" }));
    expect(state().items).toHaveLength(2);
    expect(screen.getByText("imageEditor.discardConfirm.title")).toBeInTheDocument();
    const discard = screen.getAllByRole("button", { name: "imageEditor.discard" });
    fireEvent.click(discard[discard.length - 1]);
    expect(state().items).toHaveLength(0);
  });

  it("编辑态版式：工具栏在舞台之外的底部一行，不渲染箭头，←/→ 不切图", () => {
    openEditing();
    const root = screen.getByTestId("media-viewer");
    const bar = screen.getByTestId("media-edit-toolbar");
    const row = screen.getByTestId("media-toolbar-row");
    expect(row.parentElement).toBe(root);
    expect(row.contains(bar)).toBe(true);
    expect(screen.getByTestId("media-viewer-stage").contains(bar)).toBe(false);
    expect(Array.from(root.children).indexOf(row)).toBeGreaterThan(
      Array.from(root.children).indexOf(screen.getByTestId("media-viewer-stage")),
    );
    expect(screen.queryByRole("button", { name: "mediaViewer.prev" })).toBeNull();
    expect(screen.queryByRole("button", { name: "mediaViewer.next" })).toBeNull();
    const buttons = bar.querySelectorAll("button");
    expect(buttons[buttons.length - 1]).toHaveAccessibleName("mediaViewer.close");
    expect(screen.getByTestId("media-viewer-title").querySelector("button")).toBeNull();
    const barClass = bar.className;
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(state().index).toBe(0);
    expect(screen.getByTestId("media-edit-toolbar")).toBe(bar);
    expect(bar.className).toBe(barClass);
  });

  it("视频不显示编辑入口，也不能进入编辑态", () => {
    render(<MediaViewer />);
    act(() => state().show([pathItem("D:/v/clip.mp4", "video")], 0, null));
    expect(screen.queryByRole("button", { name: "chat:mediaMenu.edit" })).toBeNull();
    act(() => state().enterEdit());
    expect(state().editMode).toBe(false);
  });
});
