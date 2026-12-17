// @vitest-environment jsdom
/**
 * 提示条里不依赖同事转发的两类条目：待接受列表里的新单、系统通知那一套转进来的提醒。
 * 同事通知、派出任务状态那几类见 `stripItems.test.ts`（Me 里随同事转发一起剥掉）。
 */
import { describe, expect, it, vi } from "vitest";
import { i18n } from "../../../i18n";
import { COLLEAGUE_NOTIFY_EVENT as EVENT } from "../../collab/colleague-notify/notifyRules";
import {
  agentIntakeItem,
  intakeItem,
  intakeListing,
  quietIntakeItem,
} from "../../issues/intake/intakeTestFixtures";
import { STRIP_ROW, STRIP_TARGET } from "./stripConstants";
import {
  collectStripItems,
  hasArrivalSince,
  stripIntakeItems,
  stripStamps,
  type StripSources,
} from "./stripItems";
import { watchedIntakeItem as watchedItem } from "./stripTestFixtures";

const NONE: ReadonlySet<string> = new Set();

function sources(patch: Partial<StripSources> = {}): StripSources {
  return { notifications: [], neutralized: NONE, issues: [], intake: [], ...patch };
}

describe("待接受列表里的新单", () => {
  it("只算基线之后新到的、没被折叠的、还没在提示条里看过的待处理单；同事转发转成的不算", () => {
    const listing = intakeListing([
      watchedItem("in-old"),
      watchedItem("in-new"),
      quietIntakeItem({ id: "in-quiet" }),
      intakeItem({ id: "in-member" }),
      agentIntakeItem({ id: "in-agent" }),
      intakeItem({ id: "in-colleague", source: "colleague" }),
      // 命中规则已经自动接收的：不是待处理，不进提示条。
      watchedItem("in-auto", { state: "accepted" }),
      watchedItem("in-read"),
    ]);
    const baseline = new Set(["in-old"]);
    const read = new Set(["in-read"]);
    // 原断言 toEqual(["in-new"])：只算外部人员。用户 12-01 定新待办都要提醒（系统通知方案 N1、N2），
    // 成员和 Agent 提议的单也进提示条；折叠、已处理、已看过的照旧不进。
    expect(stripIntakeItems(listing, baseline, read).map((item) => item.id)).toEqual([
      "in-new",
      "in-member",
      "in-agent",
    ]);
    // 还没读到过列表（没有基线）时一条都不算，免得把积压的单全列出来。
    expect(stripIntakeItems(listing, null, read)).toEqual([]);
    expect(stripIntakeItems(null, baseline, read)).toEqual([]);
  });

  it("新单去待办页「待接受」选中这一条；没有通知 id", () => {
    const intake = watchedItem("in-9", {
      actorDisplay: "赵六",
      title: "更新安装包说明文档",
      createdAt: 5_000,
    });
    expect(collectStripItems(sources({ intake: [intake] }))).toEqual([
      {
        id: "intake:in-9",
        kind: EVENT.INTAKE_NEW,
        actor: { display: "赵六" },
        title: "更新安装包说明文档",
        at: 5_000,
        target: { kind: STRIP_TARGET.ISSUES, row: STRIP_ROW.INTAKE, ref: "in-9" },
        stamp: "intake:in-9",
      },
    ]);
  });

  it("没有显示名时用发起人账号", () => {
    const [item] = collectStripItems(sources({ intake: [watchedItem("in-1")] }));
    expect(item?.actor.display).toBe("octocat");
  });

  it("Agent 提议的单不把来源对话 id 当名字", () => {
    // 测试里 i18n 没初始化、t 回 undefined；让它原样返回键名，看走的是「来源：Agent」这条文案。
    const t = vi.spyOn(i18n, "t").mockImplementation(((key: string) => key) as never);
    const [item] = collectStripItems(sources({ intake: [agentIntakeItem({ id: "in-a" })] }));
    t.mockRestore();
    expect(item?.actor.display).not.toBe("t-origin");
    expect(item?.actor.display).toMatch(/agent$/);
  });
});

describe("系统通知那一套转进来的提醒", () => {
  it("带着和系统通知同一个点击目标；内容变了算新到达", () => {
    const target = { kind: "thread", thread_id: "t-1" } as const;
    const entry = {
      key: "q-1",
      kind: EVENT.QUESTION_PENDING,
      source: "周报",
      text: "要不要发给老板？",
      at: 7_000,
      target,
      stamp: "q-1",
    };
    const [item] = collectStripItems(sources({ os: [entry] }));
    expect(item).toEqual({
      id: "os:q-1",
      kind: EVENT.QUESTION_PENDING,
      actor: { display: "周报" },
      title: "要不要发给老板？",
      at: 7_000,
      target: { kind: STRIP_TARGET.NOTICE, ref: "q-1", notify: target },
      stamp: "os:q-1",
    });
    const dismissed = new Set(stripStamps(item ? [item] : []));
    const again = collectStripItems(sources({ os: [{ ...entry, stamp: "q-1#2" }] }));
    expect(hasArrivalSince(again, dismissed)).toBe(true);
  });
});
