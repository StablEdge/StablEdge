/** 「待接受」统一条目的映射。纯函数；和宿主对照的用例在 `pendingItem.golden.test.ts`。 */
import { describe, expect, it } from "vitest";
import { pendingOffer } from "../colleague/pendingOfferTestFixtures";
import { offerDeeplink } from "../colleague/pendingOffers";
import { agentIntakeItem, intakeItem, quietIntakeItem } from "../intake/intakeTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import {
  intakePendingSource,
  isAwaitingDecision,
  pendingDecisionCount,
  pendingItemsOf,
  pendingKey,
  splitPendingItems,
  type PendingItemInput,
} from "./pendingItem";
import {
  AUTO_ACCEPTED_WINDOW_MS,
  INTAKE_DECIDED_BY_AUTO,
  PENDING_AUTO_REASON,
  PENDING_FROM_KIND,
  PENDING_SOURCE,
  PENDING_STATE,
} from "./pendingItemConstants";
import {
  autoAcceptedIntake,
  autoAcceptedItem,
  colleagueRequestIntake,
  colleagueShareIntake,
  declinedBackIssue,
  PENDING_COLLEAGUE_NAME,
  PENDING_COLLEAGUE_UUID,
  PENDING_NOW,
  pendingItem,
} from "./pendingItemTestFixtures";

function itemsOf(input: Partial<PendingItemInput>) {
  return pendingItemsOf({ offers: [], intake: [], issues: [], now: PENDING_NOW, ...input });
}

const keys = (input: Partial<PendingItemInput>) => itemsOf(input).map((item) => item.key);

describe("intakePendingSource", () => {
  it("同事来源按宿主许不许交给 Agent 分成两种，其余按来源", () => {
    expect(intakePendingSource(colleagueRequestIntake())).toBe(PENDING_SOURCE.colleagueRequest);
    expect(intakePendingSource(colleagueShareIntake())).toBe(PENDING_SOURCE.colleagueShare);
    expect(intakePendingSource(agentIntakeItem())).toBe(PENDING_SOURCE.agentProposal);
    expect(intakePendingSource(intakeItem({ source: "github" }))).toBe(PENDING_SOURCE.external);
    expect(intakePendingSource(intakeItem({ source: "feishu" }))).toBe(PENDING_SOURCE.external);
    expect(intakePendingSource(intakeItem({ source: "feishu_project" }))).toBe(
      PENDING_SOURCE.external,
    );
    // 团队指派宿主不许交给 Agent，也仍然算外部来源，不会被当成同事请求。
    expect(intakePendingSource(intakeItem({ source: "team", handoffAllowed: false }))).toBe(
      PENDING_SOURCE.external,
    );
  });
});

describe("pendingItemsOf", () => {
  it("三条路进同一张表，key 是来源加原始 id", () => {
    const listed = keys({
      offers: [pendingOffer({ shareUuid: "s-1", createdAt: 1 })],
      intake: [intakeItem({ id: "in-1", createdAt: 2 })],
      issues: [declinedBackIssue("d-1"), issueRecord({ id: "r-1", status: "awaiting_review" })],
    });

    // 被拒绝的那条时间取拒绝的时间（样例里是 1），和派来的任务同一时刻，按 key 排。
    expect(listed).toEqual([
      pendingKey(PENDING_SOURCE.colleagueTask, "s-1"),
      pendingKey(PENDING_SOURCE.declinedBack, "d-1"),
      pendingKey(PENDING_SOURCE.external, "in-1"),
    ]);
  });

  it("同事派来的任务一律等我接受，没有自动接收", () => {
    const [item] = itemsOf({ offers: [pendingOffer()] });

    expect(item).toMatchObject({
      source: PENDING_SOURCE.colleagueTask,
      ref: { shareUuid: "share-1" },
      state: PENDING_STATE.pending,
    });
    expect(item).not.toHaveProperty("autoReason");
    expect(item).not.toHaveProperty("issueId");
  });

  it("同事来源带上同事的 uuid；外部来源不带裸 id", () => {
    const [request] = itemsOf({ intake: [colleagueRequestIntake()] });
    const [feishu] = itemsOf({
      intake: [intakeItem({ source: "feishu", actor: "ou_abc", actorDisplay: null })],
    });

    expect(request?.from).toEqual({
      kind: PENDING_FROM_KIND.colleague,
      uuid: PENDING_COLLEAGUE_UUID,
      display: PENDING_COLLEAGUE_NAME,
    });
    expect(feishu?.from).toStrictEqual({ kind: PENDING_FROM_KIND.external, display: "" });
  });

  it("标题：外部标题为空时用建议标题", () => {
    const [item] = itemsOf({ intake: [intakeItem({ title: "", suggestedTitle: "修复登录页" })] });

    expect(item?.title).toBe("修复登录页");
  });

  it("折叠的外部单、已拒绝的、本人接受的都不列", () => {
    const listed = keys({
      intake: [
        quietIntakeItem(),
        intakeItem({ id: "in-rejected", state: "rejected" }),
        autoAcceptedIntake({ id: "in-self", decidedBy: "self" }),
      ],
    });

    expect(listed).toEqual([]);
  });

  it("派来的任务已有待处理的待接入代表它时只列一条", () => {
    const listed = keys({
      offers: [pendingOffer({ shareUuid: "s-dup" })],
      intake: [colleagueShareIntake({ id: "in-dup", link: offerDeeplink("s-dup") })],
    });

    expect(listed).toEqual([pendingKey(PENDING_SOURCE.colleagueShare, "in-dup")]);
  });
});

describe("自动接收的单（待接入规则）", () => {
  it("列为已自动接收，带上原因和宿主建好的任务", () => {
    const [item] = itemsOf({ intake: [autoAcceptedIntake()] });

    expect(item).toMatchObject({
      key: pendingKey(PENDING_SOURCE.external, "in-auto"),
      state: PENDING_STATE.autoAccepted,
      autoReason: PENDING_AUTO_REASON.intakeRule,
      issueId: "iss-auto",
    });
  });

  it("不算等我处理的：不进待接受那一段，不计角标", () => {
    const items = itemsOf({
      offers: [pendingOffer()],
      intake: [autoAcceptedIntake(), intakeItem({ id: "in-wait" })],
    });
    const { pending, autoAccepted } = splitPendingItems(items);

    expect(pending.map((item) => item.key)).toEqual([
      pendingKey(PENDING_SOURCE.colleagueTask, "share-1"),
      pendingKey(PENDING_SOURCE.external, "in-wait"),
    ]);
    expect(autoAccepted.map((item) => item.key)).toEqual([
      pendingKey(PENDING_SOURCE.external, "in-auto"),
    ]);
    expect(pendingDecisionCount(items)).toBe(pending.length);
  });

  it("只有自动接收的单时角标是 0", () => {
    const items = itemsOf({ intake: [autoAcceptedIntake()] });

    expect(items).toHaveLength(1);
    expect(pendingDecisionCount(items)).toBe(0);
  });

  it("排在等我处理的后面，哪怕它来得更早", () => {
    const items = itemsOf({
      intake: [autoAcceptedIntake({ createdAt: 1 }), intakeItem({ id: "in-wait", createdAt: 9 })],
    });

    expect(items.map((item) => item.state)).toEqual([
      PENDING_STATE.pending,
      PENDING_STATE.autoAccepted,
    ]);
  });

  it("只留保留期内的：刚好到期的还在，再早一毫秒就不列", () => {
    const edge = PENDING_NOW - AUTO_ACCEPTED_WINDOW_MS;

    expect(keys({ intake: [autoAcceptedIntake({ decidedAt: edge })] })).toHaveLength(1);
    expect(keys({ intake: [autoAcceptedIntake({ decidedAt: edge - 1 })] })).toEqual([]);
  });

  it("没有处理时间或任务 id 的旧数据：前者不列，后者照列但不带任务", () => {
    const noTime = autoAcceptedIntake({ decidedAt: null });
    const noIssue = autoAcceptedIntake({ id: "in-no-issue", issueId: null });

    expect(keys({ intake: [noTime] })).toEqual([]);
    const [item] = itemsOf({ intake: [noIssue] });
    expect(item?.state).toBe(PENDING_STATE.autoAccepted);
    expect(item).not.toHaveProperty("issueId");
  });

  it("同事来源被规则自动接收时来源照常分类", () => {
    const [item] = itemsOf({
      intake: [
        colleagueShareIntake({
          state: "accepted",
          decidedBy: INTAKE_DECIDED_BY_AUTO,
          decidedAt: PENDING_NOW,
          issueId: "iss-2",
        }),
      ],
    });

    expect(item).toMatchObject({
      source: PENDING_SOURCE.colleagueShare,
      state: PENDING_STATE.autoAccepted,
    });
  });
});

describe("自动模式下会接收（观察模式记的提示）", () => {
  it("等我处理、宿主记了的才带；没记的不带这个字段", () => {
    const [would] = itemsOf({ intake: [intakeItem({ wouldAccept: true })] });
    const [plain] = itemsOf({ intake: [intakeItem({ wouldAccept: false })] });

    expect(would?.wouldAccept).toBe(true);
    expect(plain).not.toHaveProperty("wouldAccept");
  });

  it("只是提示：这条仍然等我处理，照常计入件数，不会被当成已接受", () => {
    const items = itemsOf({ intake: [intakeItem({ wouldAccept: true })] });

    expect(items.map((item) => item.state)).toEqual([PENDING_STATE.pending]);
    expect(items[0]).not.toHaveProperty("autoReason");
    expect(items[0]).not.toHaveProperty("issueId");
    expect(pendingDecisionCount(items)).toBe(1);
    expect(splitPendingItems(items).autoAccepted).toEqual([]);
  });

  it("已自动接收的不带，哪怕宿主当时记过", () => {
    const [item] = itemsOf({ intake: [autoAcceptedIntake({ wouldAccept: true })] });

    expect(item?.state).toBe(PENDING_STATE.autoAccepted);
    expect(item).not.toHaveProperty("wouldAccept");
  });

  it("同事派来的任务、被拒绝退回的任务没有这个字段", () => {
    const items = itemsOf({ offers: [pendingOffer()], issues: [declinedBackIssue()] });

    expect(items).toHaveLength(2);
    expect(items.filter((item) => "wouldAccept" in item)).toEqual([]);
  });
});

describe("拆分与计数", () => {
  it("isAwaitingDecision 只认等我处理的", () => {
    expect(isAwaitingDecision(pendingItem())).toBe(true);
    expect(isAwaitingDecision(autoAcceptedItem())).toBe(false);
  });

  it("拆分后各自保持原顺序", () => {
    const first = pendingItem({ key: "a" });
    const second = pendingItem({ key: "b" });
    const auto = autoAcceptedItem();

    expect(splitPendingItems([first, auto, second])).toEqual({
      pending: [first, second],
      autoAccepted: [auto],
    });
  });
});
