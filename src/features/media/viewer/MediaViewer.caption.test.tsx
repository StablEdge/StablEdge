/**
 * 生图结果的说明区（Q-284）：带 `caption` 的项在工具栏行下方显示模型与提示词全文，可复制；
 * 没有 `caption` 的图片不渲染说明区，编辑模式下也隐藏。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MediaViewer } from "./MediaViewer";
import { MEDIA_CAPTION_TEST_ID } from "./MediaViewerCaption";
import { srcItem } from "./mediaSource";
import { useMediaViewerStore } from "./mediaViewerStore";
import type { MediaItem } from "./mediaViewerTypes";

const clipboard = vi.hoisted(() => ({ copyText: vi.fn((_text: string) => Promise.resolve(true)) }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../../i18n", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("../../../components/Chat/messageText", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../components/Chat/messageText")>()),
  copyText: clipboard.copyText,
}));
vi.mock("./useVideoBlobUrl", () => ({
  useVideoBlobUrl: () => ({ status: "loading", size: null }),
}));
vi.mock("../image-editor/ImageAnnotator", async () => {
  const { useImperativeHandle } = await import("react");
  type Handle = { exportPng: () => Promise<Blob>; hasChanges: () => boolean; reset: () => void };
  function ImageAnnotator(props: { ref?: import("react").Ref<Handle> }) {
    useImperativeHandle(props.ref, () => ({
      exportPng: () => Promise.resolve(new Blob()),
      hasChanges: () => false,
      reset: () => {},
    }));
    return <div data-testid="fake-annotator" />;
  }
  return { ImageAnnotator };
});

const PROMPT = "一只橘猫趴在机械键盘上，午后阳光，胶片质感\n第二行补充说明";
const GENERATED: MediaItem = {
  ...srcItem("data:image/png;base64,GGGG", "gen.png"),
  caption: { prompt: PROMPT, model: "Seedream 4.0" },
};
const NO_MODEL: MediaItem = {
  ...srcItem("data:image/png;base64,NNNN", "no-model.png"),
  caption: { prompt: "只有提示词" },
};
const PLAIN = srcItem("data:image/png;base64,PPPP", "plain.png");

function state() {
  return useMediaViewerStore.getState();
}

function openViewer(items: MediaItem[], index = 0) {
  render(<MediaViewer />);
  act(() => state().show(items, index, "thread-1"));
}

beforeEach(() => {
  clipboard.copyText.mockClear();
  act(() => state().close());
});

describe("MediaViewer 生图说明区", () => {
  it("没有 caption 的图片不渲染说明区", () => {
    openViewer([PLAIN]);
    expect(screen.getByTestId("media-viewer")).toBeInTheDocument();
    expect(screen.queryByTestId(MEDIA_CAPTION_TEST_ID)).toBeNull();
  });

  it("有 caption 时显示模型与提示词全文，位于工具栏行之后", () => {
    openViewer([GENERATED]);
    const caption = screen.getByTestId(MEDIA_CAPTION_TEST_ID);
    expect(caption).toHaveTextContent("mediaViewer.caption.model");
    expect(screen.getByTestId("media-viewer-caption-model")).toHaveTextContent("Seedream 4.0");
    expect(screen.getByTestId("media-viewer-caption-prompt").textContent).toBe(PROMPT);
    expect(screen.getByTestId("media-viewer-caption-prompt")).toHaveClass(
      "overflow-y-auto",
      "select-text",
    );
    const row = screen.getByTestId("media-toolbar-row");
    expect(row.compareDocumentPosition(caption) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("没有模型时只显示提示词，不出「模型」标签", () => {
    openViewer([NO_MODEL]);
    expect(screen.getByTestId("media-viewer-caption-prompt")).toHaveTextContent("只有提示词");
    expect(screen.queryByTestId("media-viewer-caption-model")).toBeNull();
    expect(screen.queryByText("mediaViewer.caption.model")).toBeNull();
  });

  it("复制提示词：复制全文，按钮短暂变成「已复制」，查看器不关", async () => {
    openViewer([GENERATED]);
    fireEvent.click(screen.getByRole("button", { name: "mediaViewer.caption.copyPrompt" }));
    expect(clipboard.copyText).toHaveBeenCalledWith(PROMPT);
    await waitFor(() =>
      expect(screen.getByTestId("media-viewer-caption-copy")).toHaveAttribute(
        "aria-label",
        "actions.copied",
      ),
    );
    fireEvent.click(screen.getByTestId("media-viewer-caption-prompt"));
    expect(state().items).toHaveLength(1);
  });

  it("左右切到没有 caption 的图片时说明区消失，切回来再出现", () => {
    openViewer([GENERATED, PLAIN]);
    expect(screen.getByTestId(MEDIA_CAPTION_TEST_ID)).toBeInTheDocument();
    act(() => state().next());
    expect(screen.queryByTestId(MEDIA_CAPTION_TEST_ID)).toBeNull();
    act(() => state().prev());
    expect(screen.getByTestId(MEDIA_CAPTION_TEST_ID)).toBeInTheDocument();
  });

  it("编辑模式下隐藏说明区", () => {
    openViewer([GENERATED]);
    fireEvent.click(screen.getByRole("button", { name: "chat:mediaMenu.edit" }));
    expect(state().editMode).toBe(true);
    expect(screen.queryByTestId(MEDIA_CAPTION_TEST_ID)).toBeNull();
  });
});
