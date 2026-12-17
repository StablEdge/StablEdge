import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserQuestionAnchor } from "../../../components/Chat/useQuestionNav";
import type { RenderTurn } from "../../../stores/chatStore";
import type { QuestionSourceInfo } from "../question-nav/questionSource";
import { SUBAGENT_WAKE_MARKER } from "../../background-subagents/subagentWakeText";

vi.mock("../question-nav/questionSource", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../question-nav/questionSource")>();
  return { ...actual, sourceFromText: vi.fn(actual.sourceFromText) };
});
vi.mock("../../../components/Chat/useQuestionNav", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../components/Chat/useQuestionNav")>();
  return { ...actual, questionPreview: vi.fn(actual.questionPreview) };
});

const { questionPreview, replyModelByUserTurn } =
  await import("../../../components/Chat/useQuestionNav");
const { isPeerQuestion, isSubagentQuestion, mergeSources, sourceFromText } =
  await import("../question-nav/questionSource");
const { buildQuestions, buildRemoteIndex, createUserMessageIndexCache } =
  await import("./userMessageIndexCache");
type HostUserMessage = import("./userMessageIndexCache").HostUserMessage;
type Sources = ReadonlyMap<string, QuestionSourceInfo>;

const parseSpy = vi.mocked(sourceFromText);
const previewSpy = vi.mocked(questionPreview);

const wake = (worker: string, title: string) =>
  `${SUBAGENT_WAKE_MARKER}以下是结论：\n\n### researcher「${title}」· 完成 · 用时 1:00\nworker_id: ${worker}\n\n结论   正文\n第二行`;

/** 改动前的逐条全量算法，作为等价性的对照。 */
function reference(
  remote: HostUserMessage[],
  liveTurns: RenderTurn[],
  loaded: Sources,
): UserQuestionAnchor[] {
  const byTurn = new Map<string, { anchor: UserQuestionAnchor; raw: string }>();
  for (const message of remote) {
    const source = mergeSources(
      message.origin,
      loaded.get(message.turnId),
      sourceFromText(message.content, undefined),
      message.createdAt ? { sourceAt: message.createdAt } : undefined,
    );
    byTurn.set(message.turnId, {
      raw: message.content,
      anchor: {
        ...source,
        turnId: message.turnId,
        seqNo: message.seqNo,
        content: "",
        ...(message.modelKey ? { modelKey: message.modelKey } : {}),
      },
    });
  }
  const liveModels = replyModelByUserTurn(liveTurns);
  for (const turn of liveTurns) {
    if (turn.role !== "user") continue;
    const modelKey = liveModels.get(turn.turnId);
    const previous = byTurn.get(turn.turnId)?.anchor;
    const source = mergeSources(
      previous,
      loaded.get(turn.turnId),
      sourceFromText(turn.userText, turn.systemOrigin),
    );
    byTurn.set(turn.turnId, {
      raw: turn.userText || "",
      anchor: {
        ...previous,
        ...source,
        turnId: turn.turnId,
        content: "",
        ...(modelKey ? { modelKey } : {}),
      },
    });
  }
  return [...byTurn.values()]
    .map(({ anchor, raw }) => {
      const { sourceAt, ...rest } = anchor;
      const withTime = isPeerQuestion(anchor) || isSubagentQuestion(anchor);
      return {
        ...rest,
        ...(withTime && sourceAt !== undefined ? { sourceAt } : {}),
        content: questionPreview(raw, anchor),
      };
    })
    .sort(
      (left, right) =>
        (left.seqNo ?? Number.MAX_SAFE_INTEGER) - (right.seqNo ?? Number.MAX_SAFE_INTEGER),
    );
}

function hostMessages(): HostUserMessage[] {
  return [
    {
      turnId: "u1",
      seqNo: 1,
      createdAt: 11,
      content: "  普通\n\n问题  ",
      modelKey: "gpt",
      origin: {},
    },
    {
      turnId: "u2",
      seqNo: 3,
      createdAt: 12,
      content: "【消息互通】UB 部署完成",
      origin: { source: "peer", peerFromThreadId: "t-ub" },
    },
    { turnId: "u3", seqNo: 5, createdAt: 13, content: wake("w-3", "盘点"), origin: {} },
    {
      turnId: "u4",
      seqNo: 7,
      createdAt: 14,
      content: "飞书渠道转来的回答",
      origin: { source: "question_answer" },
    },
    { turnId: "u5", seqNo: 9, createdAt: 15, content: "旧 Host 来信", origin: {} },
  ];
}

const LOADED: Sources = new Map([
  ["u5", { source: "peer", peerFromThreadId: "t-dab", peerFromTitle: "DAB", sourceAt: 99 }],
]);

function liveTurns(streamText: string): RenderTurn[] {
  return [
    { turnId: "u3", role: "user", userText: wake("w-3", "盘点"), systemOrigin: "subagent_results" },
    { turnId: "a3", role: "assistant", modelKey: "claude" },
    { turnId: "u6", role: "user", userText: "插件\t继续", systemOrigin: "plugin_resume" },
    { turnId: "a6", role: "assistant", modelKey: "qwen", userText: streamText },
    { turnId: "u7", role: "user", userText: wake("w-7", "本地刚到") },
  ] as RenderTurn[];
}

/** 与 hook 相同的两层调用方式。 */
function indexer(loaded: Sources) {
  const cache = createUserMessageIndexCache();
  let remote: HostUserMessage[] = [];
  let remoteIndex = buildRemoteIndex(remote, loaded, cache);
  return {
    setRemote(next: HostUserMessage[]) {
      remote = next;
      remoteIndex = buildRemoteIndex(remote, loaded, cache);
    },
    run: (turns: RenderTurn[]) => buildQuestions(remoteIndex, turns, loaded, cache),
  };
}

describe("userMessageIndexCache", () => {
  beforeEach(() => {
    parseSpy.mockClear();
    previewSpy.mockClear();
  });

  it("普通 / 来信 / 子代理唤醒 / 渠道与其它系统轮的输出与逐条全量算法逐字一致", () => {
    const remote = hostMessages();
    const index = indexer(LOADED);
    index.setRemote(remote);
    for (const text of ["a", "ab", "abc"]) {
      const turns = liveTurns(text);
      expect(index.run(turns)).toEqual(reference(remote, turns, LOADED));
    }
    const sources = index.run(liveTurns("x")).map((question) => question.source);
    expect(sources).toEqual([
      undefined,
      "peer",
      "subagent",
      "question_answer",
      "peer",
      "plugin_resume",
      "subagent",
    ]);
  });

  it("本地轮次换新数组但内容不变：不再解析，返回同一个数组", () => {
    const index = indexer(LOADED);
    index.setRemote(hostMessages());
    const first = index.run(liveTurns("a"));
    parseSpy.mockClear();
    previewSpy.mockClear();
    const second = index.run(liveTurns("ab"));
    expect(second).toBe(first);
    expect(parseSpy).not.toHaveBeenCalled();
    expect(previewSpy).not.toHaveBeenCalled();
  });

  it("新增一条用户轮：只解析这一条，其余条目沿用原对象", () => {
    const index = indexer(LOADED);
    index.setRemote(hostMessages());
    const first = index.run(liveTurns("a"));
    parseSpy.mockClear();
    previewSpy.mockClear();
    const grown = [
      ...liveTurns("a"),
      { turnId: "u8", role: "user", userText: "新问题" },
    ] as RenderTurn[];
    const next = index.run(grown);
    expect(next).not.toBe(first);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(parseSpy).toHaveBeenCalledWith("新问题", undefined);
    expect(previewSpy).toHaveBeenCalledTimes(1);
    expect(next.slice(0, first.length)).toEqual(first);
    first.forEach((question, index) => expect(next[index]).toBe(question));
    expect(next.at(-1)).toEqual({ turnId: "u8", content: "新问题" });
  });

  it("Host 列表换新：按新内容重算，内容相同的条目不重解析", () => {
    const index = indexer(LOADED);
    index.setRemote(hostMessages());
    const first = index.run(liveTurns("a"));
    parseSpy.mockClear();
    const changed = hostMessages().map((message) =>
      message.turnId === "u1" ? { ...message, content: "改过的问题", seqNo: 2 } : message,
    );
    index.setRemote(changed);
    const turns = liveTurns("a");
    const next = index.run(turns);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(next).toEqual(reference(changed, turns, LOADED));
    expect(next[0]).toEqual({ turnId: "u1", seqNo: 2, content: "改过的问题", modelKey: "gpt" });
    expect(next[1]).toBe(first[1]);
  });

  it("Host 列表换新但内容全同：返回同一个数组", () => {
    const index = indexer(LOADED);
    index.setRemote(hostMessages());
    const first = index.run(liveTurns("a"));
    index.setRemote(hostMessages());
    expect(index.run(liveTurns("a"))).toBe(first);
  });

  it("已加载段来源变化时对应条目随之更新", () => {
    const cache = createUserMessageIndexCache();
    const remote = hostMessages();
    const turns = liveTurns("a");
    const before = buildQuestions(buildRemoteIndex(remote, LOADED, cache), turns, LOADED, cache);
    const loaded: Sources = new Map([["u1", { source: "peer", peerFromTitle: "UB", sourceAt: 5 }]]);
    const after = buildQuestions(buildRemoteIndex(remote, loaded, cache), turns, loaded, cache);
    expect(after).not.toBe(before);
    expect(after).toEqual(reference(remote, turns, loaded));
    expect(after[0]).toMatchObject({ source: "peer", peerFromTitle: "UB", sourceAt: 5 });
  });
});
