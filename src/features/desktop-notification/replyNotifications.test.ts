// @vitest-environment jsdom

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  outcomes: [] as string[],
}));

vi.mock("../../platform/invoke", () => ({ invokeCmd: mocks.invokeCmd }));
vi.mock("../../platform/log", () => ({ logger: { warn: vi.fn(), debug: vi.fn() } }));
vi.mock("../../stores/chatStore", () => ({ useChatStore: vi.fn() }));
vi.mock("../chat-workspace/chatPaneVisibility", () => ({
  useChatPaneHiddenFlags: vi.fn(),
  resolveChatPaneVisibility: vi.fn(),
}));

import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { setLocalWatchingCheck } from "../../platform/notification";
import {
  isWatchingThreadHere,
  reportDisplayedThreads,
  resetDisplayedThreadsReport,
} from "./displayedThreadsReport";
import { firstReadableLine, replyExcerpt, retractSeenReplies } from "./replyNotifications";
import { publishTurnSummary, resetTurnSummaryNotifications } from "./turnSummaryNotifications";

const TID = "thread-db";
const OTHER = "thread-other";
const NAME = "数据库迁移脚本";
const REPLY = "## 结论\n\n迁移脚本已写好，**三张表**都加了索引。\n\n| a | b |\n|---|---|";

interface NotifyRequest {
  title: string;
  body: string;
  backgroundOnly: boolean;
  dedupeKey: string | null;
  tag: string | null;
}

function callsOf(cmd: string): Array<{ request: NotifyRequest }> {
  return mocks.invokeCmd.mock.calls
    .filter(([name]) => name === cmd)
    .map(([, args]) => args as { request: NotifyRequest });
}

function notifyRequests(): NotifyRequest[] {
  return callsOf(CMD.DESKTOP_NOTIFY).map((call) => call.request);
}

function focus(focused: boolean): void {
  vi.spyOn(document, "hasFocus").mockReturnValue(focused);
}

function publish(turnKey: string): void {
  publishTurnSummary(TID, turnKey, { threadName: NAME, reply: REPLY });
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

let offWatching: () => void = () => {};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.outcomes = [];
  mocks.invokeCmd.mockImplementation((cmd: string) => {
    if (cmd === CMD.DESKTOP_NOTIFY) return Promise.resolve(mocks.outcomes.shift() ?? "shown");
    return Promise.resolve(true);
  });
  resetDisplayedThreadsReport();
  resetTurnSummaryNotifications();
  offWatching = setLocalWatchingCheck(isWatchingThreadHere);
});

afterEach(() => {
  offWatching();
  vi.restoreAllMocks();
});

describe("「已回复」系统通知：只有没在看的对话答完才弹（用户 12-09 定乙）", () => {
  it("前台、正在看这个对话：不弹", async () => {
    focus(true);
    reportDisplayedThreads([TID]);
    publish("s1");
    await settle();
    expect(notifyRequests()).toEqual([]);
  });

  it("前台、看的是别的对话：弹系统通知，标题带对话名、正文是回复第一行", async () => {
    focus(true);
    reportDisplayedThreads([OTHER]);
    mocks.outcomes = ["foreground", "shown"];
    publish("s2");
    await vi.waitFor(() => expect(notifyRequests()).toHaveLength(2));
    const [first, resent] = notifyRequests();
    expect(first.backgroundOnly).toBe(true);
    expect(resent).toMatchObject({
      backgroundOnly: false,
      dedupeKey: `${TID}:stream-done:s2:fg`,
      tag: `reply:${TID}`,
      body: "迁移脚本已写好，三张表都加了索引。",
    });
    expect(resent.title.endsWith(` · ${NAME}`)).toBe(true);
  });

  it("后台：照旧弹，只发一次", async () => {
    focus(false);
    reportDisplayedThreads([TID]);
    publish("s3");
    await vi.waitFor(() => expect(notifyRequests()).toHaveLength(1));
    expect(notifyRequests()[0]).toMatchObject({ backgroundOnly: true, tag: `reply:${TID}` });
  });

  it("刚切过去、宿主还按旧列表回 foreground：发前再看一眼，不补发", async () => {
    focus(true);
    reportDisplayedThreads([OTHER]);
    mocks.invokeCmd.mockImplementationOnce(() => {
      reportDisplayedThreads([TID]);
      return Promise.resolve("foreground");
    });
    publish("s4");
    await settle();
    expect(notifyRequests()).toHaveLength(1);
  });

  it("同一对话连续答完用同一个 tag；用户切到这个对话后按 tag 撤回", async () => {
    focus(false);
    publish("s5");
    publish("s6");
    await vi.waitFor(() => expect(notifyRequests()).toHaveLength(2));
    expect(new Set(notifyRequests().map((request) => request.tag))).toEqual(
      new Set([`reply:${TID}`]),
    );

    focus(true);
    reportDisplayedThreads([TID]);
    const retracts = callsOf(CMD.DESKTOP_NOTIFY_RETRACT);
    expect(retracts).toEqual([
      { request: { tag: `reply:${TID}`, target: { kind: "thread", thread_id: TID } } },
    ]);
    retractSeenReplies([TID]);
    expect(callsOf(CMD.DESKTOP_NOTIFY_RETRACT)).toHaveLength(1);
  });
});

describe("回复第一行", () => {
  it("跳过标题、围栏、表格分隔行，去掉 md 记号；只有标题时用标题", () => {
    expect(firstReadableLine("```ts\n```\n|:-:|---|\n> - **要点**：已完成")).toBe("要点：已完成");
    expect(firstReadableLine("# 只有标题\n\n")).toBe("只有标题");
    expect(firstReadableLine("")).toBe("");
  });

  it("截到 80 字加省略号", () => {
    const long = "字".repeat(100);
    expect(replyExcerpt(long)).toBe(`${"字".repeat(80)}…`);
  });
});
