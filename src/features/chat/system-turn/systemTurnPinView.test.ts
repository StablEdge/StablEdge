import {
  CalendarClock,
  Info,
  Inbox,
  MessageSquareReply,
  Play,
  SquareTerminal,
} from "../../../shared/ui/icons";
import { describe, expect, it } from "vitest";
import type { PeerMessageView } from "../../../generated/commands";
import { parseSubagentWake, wakeEntryKey } from "../../background-subagents/subagentWakeText";
import {
  EN_COMBINED_WAKE,
  EN_QUESTION_WAKE,
  EN_RESULTS_FOOTER,
  EN_SUBAGENT_WAKE,
  EN_TASK_HEADER,
  EN_TASK_WAKE,
} from "../../background-subagents/wakeTextTestFixtures";
import { scheduledDisplayContent } from "../../thread-schedule/scheduledTurnText";
import { SYSTEM_ORIGIN_SCHEDULED_TASK } from "./constants";
import { SYSTEM_TURN_SOURCE } from "./systemTurn";
import { isSystemPinOmitted, systemPinView, type SystemPinInput } from "./systemTurnPinView";

const DICT: Record<string, string> = {
  "peer.untitled": "未命名对话",
  "systemTurn.pin.peer": "来信",
  "systemTurn.pin.subagent": "子代理结果",
  "systemTurn.pin.background": "后台任务完成",
  "systemTurn.pin.mixed": "后台结果",
  "systemTurn.pin.count": "{{kind}} {{n}}",
  "systemTurn.pin.kind.subagent": "子代理",
  "systemTurn.pin.kind.terminal": "终端",
  "systemTurn.pin.kind.ci": "CI",
  "systemTurn.pin.kind.sleep": "等待",
  "systemTurn.question": "问题已回答",
  "systemTurn.schedule": "定时",
  "systemTurn.plugin": "插件继续",
  "systemTurn.pluginTitle": "插件已恢复执行",
  "systemTurn.label": "系统消息",
  "systemTurn.genericTitle": "系统送达",
  "systemTurn.peerUnknown": "其他对话",
  "worker.bg.status.done": "完成",
  "worker.bg.terminalStatus.error": "失败",
};

const t = (key: string, options?: Record<string, unknown>) =>
  (DICT[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ""));

const input = (over: Partial<SystemPinInput["turn"]>, rest: Partial<SystemPinInput> = {}) =>
  ({
    turn: { turnId: "u1", ...over },
    peerMessages: [],
    questionAnswers: undefined,
    ...rest,
  }) satisfies SystemPinInput;

const letter = (id: string, fromTitle: string, body: string) =>
  ({ id, from_title: fromTitle, from_thread_id: `t-${id}`, body }) as PeerMessageView;

describe("systemPinView：标签 · 来源 · 标题 +N", () => {
  it("来信：来源是发信对话，标题取正文首行，多封补 +N，浮层按封列出", () => {
    const view = systemPinView(
      input(
        { systemOrigin: "peer_message" },
        {
          peerMessages: [letter("m1", "UB 会话", "## 部署完成\n细节"), letter("m2", "", "第二封")],
        },
      ),
      t,
    );
    expect(view).toMatchObject({
      source: SYSTEM_TURN_SOURCE.PEER,
      label: "来信",
      origin: "UB 会话",
      title: "部署完成",
      more: 1,
    });
    expect(view.entries.map((entry) => entry.heading)).toEqual(["UB 会话", "未命名对话"]);
  });

  it("子代理结果：来源是任务标题，标题取结论首行，图标 Inbox", () => {
    const view = systemPinView(input({ userText: EN_SUBAGENT_WAKE }), t);
    expect(view).toMatchObject({
      icon: Inbox,
      label: "子代理结果",
      origin: "Price check for A",
      title: "Basic $9/mo",
      more: 1,
    });
    expect(view.entries).toHaveLength(2);
    expect(view.entries[0].heading).toBe("完成 · Price check for A");
  });

  it("只有后台任务：标签「后台任务完成」，来源写种类，图标按种类取", () => {
    const text = [
      EN_TASK_HEADER,
      '### terminal "npm test" · failed · took 0:05\nworker_id: call-1\n\nshell_id=sh-1',
      EN_RESULTS_FOOTER,
    ].join("\n\n");
    const view = systemPinView(input({ userText: text }), t);
    expect(view).toMatchObject({
      icon: SquareTerminal,
      label: "后台任务完成",
      origin: "终端",
      title: "npm test",
      more: 0,
    });
    expect(view.entries[0].heading).toBe("失败 · npm test");
  });

  it("子代理与后台任务混合：标签「后台结果」，来源按种类计数，不再补 +N", () => {
    const view = systemPinView(input({ userText: EN_TASK_WAKE }), t);
    expect(view).toMatchObject({
      label: "后台结果",
      origin: "子代理 1 · 终端 2 · 等待 1",
      title: "npm test",
      more: 0,
    });
    expect(view.entries).toHaveLength(4);
  });

  it("问题已回答：来源是问题号，标题是问题标题，多条补 +N", () => {
    const view = systemPinView(
      input(
        { systemOrigin: "question_answer", userText: "Q-3：选 A\n\nQ-4：先不改" },
        {
          questionAnswers: [
            { no: "Q-3", text: "选哪个方案\n细节" },
            { no: "Q-4", text: "要不要改接口" },
          ],
        },
      ),
      t,
    );
    expect(view).toMatchObject({
      icon: MessageSquareReply,
      label: "问题已回答",
      origin: "Q-3",
      title: "选哪个方案",
      more: 1,
    });
    expect(view.entries[0].body).toBe("Q-3：选 A\n\nQ-4：先不改");
  });

  it("问题已回答但引用缺失：没有来源段，标题取回答首行", () => {
    const view = systemPinView(
      input({ systemOrigin: "question_answer", userText: "Q-3：选 A" }, { questionAnswers: [{}] }),
      t,
    );
    expect(view.origin).toBeUndefined();
    expect(view.title).toBe("Q-3：选 A");
    expect(view.more).toBe(0);
  });

  it("定时：CalendarClock，标题取正文首行（规则文案拿不到时不写来源段）", () => {
    const view = systemPinView(
      input({ systemOrigin: "scheduled_task", userText: "## 早报\n汇总昨天的进展" }),
      t,
    );
    expect(view).toMatchObject({ icon: CalendarClock, label: "定时", title: "早报", more: 0 });
    expect(view.origin).toBeUndefined();
    expect(view.entries).toHaveLength(1);
  });

  it("定时：投递器写的「⏰ 标题 ⏳」头与原位来源行同口径，标题取定时项标题，原文只留要做的事", () => {
    const text = scheduledDisplayContent("日报", "汇总今天的提交", true);
    const view = systemPinView(
      input({ systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK, userText: text }),
      t,
    );
    expect(view).toMatchObject({ icon: CalendarClock, label: "定时", title: "日报", more: 0 });
    expect(view.entries.map((entry) => entry.body)).toEqual(["汇总今天的提交"]);
    const untitled = systemPinView(input({ systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK }), t);
    expect(untitled.title).toBe("thread_schedule.notice.untitled");
  });

  it("插件继续与兜底系统轮；正文为空时没有原文可展开", () => {
    const plugin = systemPinView(input({ systemOrigin: "plugin_resume", userText: "继续" }), t);
    expect(plugin).toMatchObject({ icon: Play, label: "插件继续", title: "插件已恢复执行" });
    const empty = systemPinView(input({ userText: "" }), t);
    expect(empty).toMatchObject({ icon: Info, label: "系统消息", title: "系统送达" });
    expect(empty.entries).toEqual([]);
  });

  it("来信元数据缺失时来源写「其他对话」，标题取正文首行", () => {
    const view = systemPinView(input({ systemOrigin: "peer_message", userText: "原文" }), t);
    expect(view).toMatchObject({ label: "来信", origin: "其他对话", title: "原文" });
  });
});

describe("systemPinView：与原位同一份轮中送达去重", () => {
  /** 已在轮中送达过的同一提问。 */
  const repeated = new Set(parseSubagentWake(EN_QUESTION_WAKE).map(wakeEntryKey));

  it("唤醒轮只剩重发的提问：整条不画", () => {
    const omitted = input({ userText: EN_QUESTION_WAKE }, { omitKeys: repeated });
    expect(isSystemPinOmitted(omitted)).toBe(true);
    expect(isSystemPinOmitted(input({ userText: EN_QUESTION_WAKE }))).toBe(false);
  });

  it("结论 + 重发提问：只省提问，标题、+N 与浮层按剩下的算", () => {
    const combined = input({ userText: EN_COMBINED_WAKE }, { omitKeys: repeated });
    expect(isSystemPinOmitted(combined)).toBe(false);
    const view = systemPinView(combined, t);
    expect(view).toMatchObject({ origin: "Price check for A", more: 1 });
    expect(view.entries).toHaveLength(2);
    expect(view.entries.map((entry) => entry.heading).join()).not.toContain("Restyle panel");
    expect(systemPinView(input({ userText: EN_COMBINED_WAKE }), t).more).toBe(2);
  });

  it("不是唤醒轮时省略集不起作用", () => {
    const fallback = input({ userText: "" }, { omitKeys: repeated });
    expect(isSystemPinOmitted(fallback)).toBe(false);
    expect(systemPinView(fallback, t)).toMatchObject({ title: "系统送达" });
  });
});
