import { describe, expect, it } from "vitest";
import { MessageCircle } from "../../shared/ui/icons";
import type { ChatSegment, SegmentRole, SegmentType, UiChatMode } from "../../entities/chat/types";
import type { ChatState, ThreadRenderPageState } from "../../stores/chatState";
import { CHAT_MODE_ICONS } from "./chatModeIcons";
import {
  parseNoToolUseKey,
  resolveTabModeIcon,
  selectNoToolUseKey,
  threadHasToolUse,
} from "./tabModeIcon";

const MODES: UiChatMode[] = ["agent", "complex", "chat", "plan", "task", "focus"];

let seq = 0;
function seg(turnId: string, role: SegmentRole, segType: SegmentType): ChatSegment {
  seq += 1;
  return {
    id: `s${seq}`,
    threadId: "t",
    turnId,
    seqNo: seq,
    createdAt: seq,
    role,
    segType,
    content: "",
  };
}

const textTurn = (turnId: string) => [
  seg(turnId, "user", "user"),
  seg(turnId, "assistant", "assistant_final"),
];
const toolTurn = (turnId: string) => [
  seg(turnId, "user", "user"),
  seg(turnId, "assistant", "tool_call"),
  seg(turnId, "tool", "tool_result"),
  seg(turnId, "assistant", "assistant_final"),
];

function page(segments: ChatSegment[], hasMoreBefore: boolean): ThreadRenderPageState {
  return {
    segments,
    hasMoreBefore,
    minSeqNo: segments[0]?.seqNo ?? null,
    maxSeqNo: segments.at(-1)?.seqNo ?? null,
    totalCount: segments.length,
    revision: 1,
    loadingEarlier: false,
  };
}

function state(
  full?: ChatSegment[],
  renderPage?: ThreadRenderPageState,
  hydrated = Boolean(full),
): Pick<ChatState, "segmentsByThread" | "renderPagesByThread" | "hydratedRevisionByThread"> {
  return {
    segmentsByThread: full ? { t: full } : {},
    renderPagesByThread: renderPage ? { t: renderPage } : {},
    hydratedRevisionByThread: hydrated ? { t: 1 } : {},
  };
}

describe("resolveTabModeIcon", () => {
  it.each(MODES.flatMap((mode) => [true, false].map((used) => [mode, used] as const)))(
    "%s 模式、用过工具=%s",
    (mode, used) => {
      const bubble = !used && (mode === "agent" || mode === "complex");
      expect(resolveTabModeIcon(mode, used)).toBe(bubble ? MessageCircle : CHAT_MODE_ICONS[mode]);
    },
  );
});

describe("threadHasToolUse", () => {
  it("store 里没有这条对话的段时按用过工具处理", () => {
    expect(threadHasToolUse(state(), "t")).toBe(true);
  });

  it("纯文本回答为 false", () => {
    expect(threadHasToolUse(state([...textTurn("u1"), ...textTurn("u2")]), "t")).toBe(false);
  });

  it("出现工具段为 true", () => {
    expect(threadHasToolUse(state(toolTurn("u1")), "t")).toBe(true);
  });

  it("多轮里只有早期一轮用过工具仍为 true", () => {
    const segments = [...toolTurn("u1"), ...textTurn("u2"), ...textTurn("u3")];
    expect(threadHasToolUse(state(segments), "t")).toBe(true);
  });

  it("流式中刚追加一条 tool_call 即变为 true", () => {
    const segments = [...textTurn("u1"), seg("u2", "user", "user")];
    expect(threadHasToolUse(state(segments), "t")).toBe(false);
    expect(threadHasToolUse(state([...segments, seg("u2", "assistant", "tool_call")]), "t")).toBe(
      true,
    );
  });

  it("还没有任何回复时保持模式图标", () => {
    expect(threadHasToolUse(state([seg("u1", "user", "user")]), "t")).toBe(true);
    expect(threadHasToolUse(state([]), "t")).toBe(true);
  });

  it("只加载了尾页：更早还有段时无法排除，页内完整时可判定", () => {
    expect(threadHasToolUse(state(undefined, page(textTurn("u9"), true)), "t")).toBe(true);
    expect(threadHasToolUse(state(undefined, page(textTurn("u9"), false)), "t")).toBe(false);
    expect(threadHasToolUse(state(undefined, page(toolTurn("u9"), true)), "t")).toBe(true);
  });
});

describe("selectNoToolUseKey", () => {
  it("只列出确认没用过工具的对话，结果可还原为集合", () => {
    const s = {
      segmentsByThread: { a: textTurn("a1"), b: toolTurn("b1") },
      renderPagesByThread: {},
      hydratedRevisionByThread: { a: 1, b: 1 },
    };
    const key = selectNoToolUseKey(s, ["a", "b", "c"]);
    expect(key).toBe("a");
    expect(selectNoToolUseKey(s, ["a", "b", "c"])).toBe(key);
    expect(parseNoToolUseKey(key)).toEqual(new Set(["a"]));
    expect(parseNoToolUseKey("")).toEqual(new Set());
  });
});
