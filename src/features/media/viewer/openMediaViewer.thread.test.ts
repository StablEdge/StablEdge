/**
 * 从对话入口打开图片：同一对话的图片组成图组。
 * 历史对话按分页载入时只有 `renderPagesByThread`、`segmentsByThread` 为空——
 * 此前只读后者，图组退化成一张，箭头与计数都不出现。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import { useChatStore } from "../../../stores/chatStore";
import type { ThreadRenderPageState } from "../../../stores/chatState";
import { openImageLightbox } from "../../../components/Chat/imageLightboxStore";
import { pathItem } from "./mediaSource";
import { useMediaViewerStore } from "./mediaViewerStore";
import { openMediaViewer, threadSegments } from "./openMediaViewer";

vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("../../open-with/openWithPrefs", () => ({ readOpenWithPrefs: () => ({}) }));
vi.mock("../../open-with/resolveOpenAction", () => ({
  resolveOpenAction: () => ({ kind: "lightbox" }),
}));

const THREAD = "thread-images";
const OTHER_THREAD = "thread-other";
let seq = 0;

function segment(
  turnId: string,
  role: "user" | "assistant",
  content: string,
  threadId = THREAD,
): ChatSegment {
  seq += 1;
  return {
    id: `seg-${seq}`,
    threadId,
    turnId,
    seqNo: seq,
    createdAt: seq,
    role,
    segType: role === "user" ? "user" : "assistant_final",
    content,
  };
}

function page(segments: ChatSegment[]): ThreadRenderPageState {
  return {
    segments,
    hasMoreBefore: false,
    minSeqNo: segments[0]?.seqNo ?? null,
    maxSeqNo: segments[segments.length - 1]?.seqNo ?? null,
    totalCount: segments.length,
    revision: 1,
    loadingEarlier: false,
  };
}

function threadSegmentsFixture(): ChatSegment[] {
  return [
    segment("t1-user", "user", "看这张"),
    segment("t1-assistant", "assistant", "![first](D:/shots/a.png)"),
    segment("t2-user", "user", "再来"),
    segment("t2-assistant", "assistant", "![second](D:/shots/b.png)\n![third](D:/shots/c.png)"),
  ];
}

function viewer() {
  return useMediaViewerStore.getState();
}

beforeEach(() => {
  seq = 0;
  useChatStore.setState({ segmentsByThread: {}, renderPagesByThread: {}, fileOutputsByThread: {} });
});

afterEach(() => {
  viewer().close();
});

describe("从对话打开图片时的图组", () => {
  it("分页载入的对话（segmentsByThread 为空）：图组包含同一对话的其他图片", () => {
    const other = [segment("o-assistant", "assistant", "![x](D:/other/x.png)", OTHER_THREAD)];
    useChatStore.setState({
      renderPagesByThread: { [THREAD]: page(threadSegmentsFixture()), [OTHER_THREAD]: page(other) },
    });
    openMediaViewer({ item: pathItem("D:/shots/b.png", "image", "second"), threadId: THREAD });
    expect(viewer().items.map((item) => item.path)).toEqual([
      "D:/shots/a.png",
      "D:/shots/b.png",
      "D:/shots/c.png",
    ]);
    expect(viewer().index).toBe(1);
  });

  it("经旧灯箱入口（对话里的 Markdown 图片点击）同样拿到图组", () => {
    useChatStore.setState({ segmentsByThread: { [THREAD]: threadSegmentsFixture() } });
    openImageLightbox({ path: "D:/shots/c.png", name: "third", threadId: THREAD });
    expect(viewer().items).toHaveLength(3);
    expect(viewer().index).toBe(2);
  });

  it("从生图卡点开：枚举里这张没带说明时，用卡片带来的提示词与模型", () => {
    useChatStore.setState({ segmentsByThread: { [THREAD]: threadSegmentsFixture() } });
    const caption = { prompt: "橘猫", model: "Seedream 4.0" };
    openImageLightbox({ path: "D:/shots/b.png", name: "second", threadId: THREAD, caption });
    expect(viewer().items).toHaveLength(3);
    expect(viewer().items[viewer().index]?.caption).toEqual(caption);
    expect(viewer().items[0]?.caption).toBeUndefined();
  });

  it("完整段与分页段合并去重", () => {
    const segments = threadSegmentsFixture();
    const merged = threadSegments(
      {
        segmentsByThread: { [THREAD]: segments.slice(0, 3) },
        renderPagesByThread: { [THREAD]: page(segments.slice(2)) },
      },
      THREAD,
    );
    expect(merged.map((item) => item.id)).toEqual(segments.map((item) => item.id));
  });

  it("没有 threadId 时只看当前这一张", () => {
    useChatStore.setState({ segmentsByThread: { [THREAD]: threadSegmentsFixture() } });
    openMediaViewer({ item: pathItem("D:/shots/b.png", "image") });
    expect(viewer().items).toHaveLength(1);
  });

  it("打开时只有一张、之后分页补载更早的轮次：图组随之扩充，当前张不变", () => {
    const segments = threadSegmentsFixture();
    useChatStore.setState({ renderPagesByThread: { [THREAD]: page(segments.slice(3)) } });
    openMediaViewer({ item: pathItem("D:/shots/b.png", "image"), threadId: THREAD });
    expect(viewer().items.map((item) => item.path)).toEqual(["D:/shots/b.png", "D:/shots/c.png"]);
    useChatStore.setState({ renderPagesByThread: { [THREAD]: page(segments) } });
    expect(viewer().items).toHaveLength(3);
    expect(viewer().items[viewer().index]?.path).toBe("D:/shots/b.png");
  });
});
