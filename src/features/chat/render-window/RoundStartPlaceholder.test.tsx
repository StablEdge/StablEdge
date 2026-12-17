/**
 * 占位条三态：空闲（加载起点）/ 加载中（不可点）/ 失败（重试）。加载沿用 store 的向前翻页，
 * 一页页补到出现更早的用户段为止。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import type { ChatSegment } from "../../../entities/chat/types";
import type { ThreadRenderPageState } from "../../../stores/chatState";
import { useChatStore } from "../../../stores/chatStore";
import { RoundStartPlaceholder } from "./RoundStartPlaceholder";

const TID = "thread-p";
const originalLoadEarlier = useChatStore.getState().loadEarlierMessages;

const segment = (seqNo: number, role: ChatSegment["role"]): ChatSegment =>
  ({
    id: `seg-${seqNo}`,
    threadId: TID,
    turnId: `turn-${seqNo}`,
    seqNo,
    createdAt: seqNo,
    role,
    segType: role === "user" ? "user" : "text",
    content: "",
  }) as ChatSegment;

function seedPage(over: Partial<ThreadRenderPageState> = {}) {
  const page: ThreadRenderPageState = {
    segments: [segment(20, "assistant")],
    hasMoreBefore: true,
    minSeqNo: 20,
    maxSeqNo: 20,
    totalCount: 40,
    revision: 1,
    loadingEarlier: false,
    ...over,
  };
  useChatStore.setState({ renderPagesByThread: { [TID]: page } });
}

/** 模拟向前补一页：把 segments 拼到前面并更新游标。 */
function prepend(segments: ChatSegment[], hasMoreBefore = true) {
  const page = useChatStore.getState().renderPagesByThread[TID];
  seedPage({
    ...page,
    segments: [...segments, ...page.segments],
    minSeqNo: segments[0].seqNo,
    hasMoreBefore,
  });
}

function mockLoad(impl: () => Promise<void>) {
  const load = vi.fn(impl);
  useChatStore.setState({ loadEarlierMessages: load });
  return load;
}

beforeAll(async () => {
  await initI18n("zh-CN");
});
beforeEach(() => seedPage());
afterEach(() => {
  useChatStore.setState({ loadEarlierMessages: originalLoadEarlier, renderPagesByThread: {} });
});

const placeholder = () => screen.getByTestId("round-start-placeholder");

describe("RoundStartPlaceholder", () => {
  it("空闲：说明起点在更早的记录里，右侧「加载起点」", () => {
    render(<RoundStartPlaceholder threadId={TID} />);
    expect(placeholder()).toHaveAttribute("data-state", "idle");
    expect(placeholder()).toHaveTextContent("这一轮的起点在更早的记录里");
    expect(screen.getByRole("button")).toHaveTextContent("加载起点");
    expect(placeholder().className).toContain("outline-dashed");
  });

  it("加载中显示「正在加载…」且不可点；补到更早的用户段就停", async () => {
    let finish: () => void = () => undefined;
    const load = mockLoad(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            prepend([segment(5, "user"), segment(6, "assistant")]);
            resolve();
          };
        }),
    );
    render(<RoundStartPlaceholder threadId={TID} />);
    fireEvent.click(screen.getByRole("button"));
    expect(placeholder()).toHaveAttribute("data-state", "loading");
    expect(screen.getByTestId("round-start-loading")).toHaveTextContent("正在加载…");
    expect(screen.queryByRole("button")).toBeNull();
    await act(async () => finish());
    expect(load).toHaveBeenCalledTimes(1);
    expect(placeholder()).toHaveAttribute("data-state", "idle");
  });

  it("一页里没有起点时接着往前补，直到出现用户段", async () => {
    const pages = [[segment(10, "assistant")], [segment(2, "user"), segment(3, "assistant")]];
    const load = mockLoad(async () => {
      prepend(pages.shift() ?? []);
    });
    render(<RoundStartPlaceholder threadId={TID} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button"));
    });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("没有更早记录或页没变就停，不空转", async () => {
    const load = mockLoad(async () => undefined);
    render(<RoundStartPlaceholder threadId={TID} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button"));
    });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("自动加载更早记录进行中时也显示加载中", () => {
    seedPage({ loadingEarlier: true });
    render(<RoundStartPlaceholder threadId={TID} />);
    expect(placeholder()).toHaveAttribute("data-state", "loading");
  });

  it("失败：显示「起点加载失败」与「重试」，重试再发一次", async () => {
    const load = mockLoad(() => Promise.reject(new Error("boom")));
    render(<RoundStartPlaceholder threadId={TID} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button"));
    });
    expect(placeholder()).toHaveAttribute("data-state", "error");
    expect(placeholder()).toHaveTextContent("起点加载失败");
    const retry = screen.getByRole("button");
    expect(retry).toHaveTextContent("重试");
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(load).toHaveBeenCalledTimes(2);
  });
});
