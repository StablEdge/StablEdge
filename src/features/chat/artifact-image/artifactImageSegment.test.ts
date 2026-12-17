/**
 * `artifact_report` 登记的图片就地出图：投影成 part、不进执行过程折叠、非图片不受影响，
 * 历史重建仍按原样回挂登记调用（prompt cache 前缀不变），回放与运行态显示一致。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatState } from "../../../stores/chatState";
import type { ChatSegment } from "../../../entities/chat/types";
import {
  buildRenderTurns,
  buildRenderTurnsIncremental,
  createSegment,
} from "../../../stores/renderTurns";
import { buildHistoryFromSegments } from "../../../stores/historyBuilder";
import {
  handleStreamEvent,
  createStreamLocalState,
  type StreamContext,
} from "../../../stores/streamHandlers/index";
import { flushStreamText } from "../../../stores/streamHandlers/streamTextBuffer";
import { buildTurnSegments } from "../turn-fold/foldPlan";
import { artifactImagePart } from "./artifactImageSegment";

vi.mock("../../../stores/chatPersistence", () => ({ scheduleStreamingSave: vi.fn() }));
vi.mock("../../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const TID = "thread-art";
const TURN = "turn-assistant-art";
const STREAM = "stream-art";
const IMAGE_PATH = "D:\\work\\design\\mock.png";
const RECORDED_IMAGE = `产出物已登记: 设计稿\n路径: ${IMAGE_PATH}`;
const RECORDED_DOC = "产出物已登记: 报告\n路径: D:\\work\\report.md";
const RECORD_FAILED = "Error: AGENT_OUTPUT_PATH_NOT_FOUND: 文件不存在，未登记产出物: mock.png。";

function hiddenResult(seqNo: number, content: string, toolName = "artifact_report"): ChatSegment {
  return createSegment(TID, TURN, seqNo, "assistant", "tool_result", content, {
    toolName,
    toolCallId: `call-${seqNo}`,
    metadata: { hidden: true },
  });
}

function hiddenCall(seqNo: number, input: string): ChatSegment {
  return createSegment(TID, TURN, seqNo, "assistant", "tool_call", input, {
    toolName: "artifact_report",
    toolCallId: `call-${seqNo + 1}`,
    metadata: { hidden: true },
  });
}

function shellPair(seqNo: number): ChatSegment[] {
  const extra = { toolName: "terminal", toolCallId: `call-sh-${seqNo}` };
  return [
    createSegment(TID, TURN, seqNo, "assistant", "tool_call", '{"command":"ls"}', extra),
    createSegment(TID, TURN, seqNo + 1, "assistant", "tool_result", "ok", extra),
  ];
}

function text(seqNo: number, content: string): ChatSegment {
  return createSegment(TID, TURN, seqNo, "assistant", "assistant_final", content);
}

/** 开头正文 → 工具 → 登记设计稿 → 工具 → 结尾正文。 */
function turnSegments(recorded = RECORDED_IMAGE): ChatSegment[] {
  return [
    text(1, "开头正文"),
    ...shellPair(2),
    hiddenCall(4, '{"path":"design/mock.png"}'),
    hiddenResult(5, recorded),
    ...shellPair(6),
    text(8, "结尾正文"),
  ];
}

describe("artifactImagePart", () => {
  it("登记成功的图片：取结果里的路径，位置是结果段的 seqNo", () => {
    expect(artifactImagePart(hiddenResult(5, RECORDED_IMAGE))).toEqual({
      type: "artifact_image",
      seqNo: 5,
      toolCallId: "call-5",
      paths: [IMAGE_PATH],
    });
  });

  it("非图片产出物、登记失败、其他工具：都不出图", () => {
    expect(artifactImagePart(hiddenResult(5, RECORDED_DOC))).toBeNull();
    expect(artifactImagePart(hiddenResult(5, RECORD_FAILED))).toBeNull();
    expect(artifactImagePart(hiddenResult(5, RECORDED_IMAGE, "terminal"))).toBeNull();
    expect(artifactImagePart(hiddenCall(4, '{"path":"mock.png"}'))).toBeNull();
  });
});

describe("buildRenderTurns 投影登记图片", () => {
  it("就地出图：排在登记那一刻的位置，不生成通用工具卡", () => {
    const [turn] = buildRenderTurns(turnSegments());
    expect(turn.parts.map((part) => part.type)).toEqual([
      "output",
      "tool_call",
      "artifact_image",
      "tool_call",
      "output",
    ]);
    expect(turn.toolCalls.map((call) => call.toolName)).toEqual(["terminal", "terminal"]);
  });

  it("不进执行过程折叠：把过程切成前后两段各自折叠", () => {
    const [turn] = buildRenderTurns(turnSegments());
    const segments = buildTurnSegments(turn.parts);

    expect(segments.map((segment) => segment.kind)).toEqual([
      "parts",
      "fold",
      "parts",
      "fold",
      "parts",
    ]);
    const folded = segments.filter((s) => s.kind === "fold").flatMap((s) => s.parts);
    expect(folded.some((part) => part.type === "artifact_image")).toBe(false);
  });

  it("非图片产出物不受影响：仍然不渲染，过程整段折叠", () => {
    const [turn] = buildRenderTurns(turnSegments(RECORDED_DOC));
    expect(turn.parts.some((part) => part.type === "artifact_image")).toBe(false);
    expect(buildTurnSegments(turn.parts).map((segment) => segment.kind)).toEqual([
      "parts",
      "fold",
      "parts",
    ]);
  });

  it("历史重建（includeHidden）不投影，登记调用原样回挂进历史", () => {
    const segments = turnSegments();
    const [turn] = buildRenderTurns(segments, { includeHidden: true });
    expect(turn.parts.some((part) => part.type === "artifact_image")).toBe(false);

    const history = buildHistoryFromSegments(segments);
    const names = history.flatMap((entry) => entry.tool_calls?.map((call) => call.name) ?? []);
    expect(names).toContain("artifact_report");
    const results = history.filter((entry) => entry.type === "tool").map((e) => e.content);
    expect(results).toContain(RECORDED_IMAGE);
  });
});

function createCtx() {
  const state = {
    segmentsByThread: { [TID]: [text(1, "")] },
    activeThreadId: TID,
    streamingByThread: { [TID]: { streamId: STREAM, turnId: TURN } },
    statusTextByThread: {},
    completedUnreadThreadIds: [],
    isStreaming: true,
  } as unknown as ChatState;
  const ctx = {
    threadId: TID,
    streamId: STREAM,
    assistantTurnId: TURN,
    set: (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      Object.assign(state, typeof partial === "function" ? partial(state) : partial);
    },
    get: () => state,
    scheduleSave: vi.fn(),
  } as unknown as StreamContext;
  return { state, ctx, local: createStreamLocalState() };
}

/** 流式跑一轮：正文 → 普通工具 → 登记设计稿；返回登记结果到达前后的段落。 */
function streamTurn() {
  const { state, ctx, local } = createCtx();
  const send = (evt: Record<string, unknown>) => handleStreamEvent(evt, ctx, local);
  send({ type: "token", content: "开始" });
  send({ type: "tool_start", tool: "terminal", call_id: "call-sh", input: '{"command":"ls"}' });
  send({ type: "tool_result", tool: "terminal", call_id: "call-sh", output: "ok" });
  const art = { tool: "artifact_report", call_id: "call-art", hidden: true };
  send({ type: "tool_start", input: '{"path":"design/mock.png"}', ...art });
  flushStreamText(TID);
  const before = state.segmentsByThread[TID];
  send({ type: "tool_result", output: RECORDED_IMAGE, ...art });
  flushStreamText(TID);
  return { before, after: state.segmentsByThread[TID] };
}

describe("流式与历史回放一致", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flushStreamText(TID);
  });

  it("登记结果一到就在工具之后出图", () => {
    const { after } = streamTurn();
    const types = buildRenderTurns(after)[0].parts.map((part) => part.type);
    expect(types).toContain("artifact_image");
    expect(types.indexOf("artifact_image")).toBeGreaterThan(types.indexOf("tool_call"));
  });

  it("落库后再读回（JSON 往返）与运行态投影相同", () => {
    const { after } = streamTurn();
    const persisted = JSON.parse(JSON.stringify(after)) as ChatSegment[];
    expect(buildRenderTurns(persisted)).toEqual(buildRenderTurns(after));
  });

  it("增量构造与整段构造结果相同", () => {
    const { before, after } = streamTurn();
    const incremental = buildRenderTurnsIncremental(before, buildRenderTurns(before), after);
    expect(incremental).toEqual(buildRenderTurns(after));
    expect(incremental[0].parts.some((part) => part.type === "artifact_image")).toBe(true);
  });
});
