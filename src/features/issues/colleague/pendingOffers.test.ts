/** 同事派来、还没接受的任务（Q-135 / Q-139）：筛选、去重、进待办各处的口径。纯函数。 */
import { describe, expect, it } from "vitest";
import { TEAM_SHARE } from "../../../flavor/teamShare";
import { intakeItem } from "../intake/intakeTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import { buildRows, groupRows, issueOrder, viewCounts } from "../list/groupRows";
import { OFFER_ROW_HINT_KEY } from "../list/offerConstants";
import { opensDetail, rowActionLabelKey, rowActionsOf, rowEditable } from "../list/rowActions";
import { issueTypeOf, rowAssigneeOf, rowHintOf } from "../list/rowColumns";
import { rowSearchText } from "../list/rowSearchText";
import { quickActionKey, quickGroups, quickRowId } from "../quick/quickPanelLogic";
import { todoCount } from "../quick/todoCount";
import { ASSIGNER_UUID, inboxTaskShare, pendingOffer } from "./pendingOfferTestFixtures";
import {
  mergeFirstPage,
  offerCountByPeer,
  offerDeeplink,
  offerRow,
  pendingOffersOf,
  visibleOffers,
} from "./pendingOffers";
import { ASSIGNEE_KEY, COLLEAGUE_TASK_STATUS } from "./taskActionConstants";

const t = (key: string) => key;

describe("pendingOffersOf", () => {
  it("只留状态是待接受、没被撤回的派任务；普通转发和已接受的不算", () => {
    const offers = pendingOffersOf([
      inboxTaskShare("a"),
      inboxTaskShare("b", COLLEAGUE_TASK_STATUS.accepted),
      inboxTaskShare("c", COLLEAGUE_TASK_STATUS.pending, { revoked: true }),
      inboxTaskShare("d", COLLEAGUE_TASK_STATUS.pending, { task: null }),
      inboxTaskShare("e", COLLEAGUE_TASK_STATUS.declined),
    ]);
    expect(offers.map((offer) => offer.shareUuid)).toEqual(["a"]);
    expect(offers[0]).toMatchObject({
      title: "task-a",
      assignerUuid: ASSIGNER_UUID,
      assignerName: "陈思远",
      createdAt: Date.parse("2026-11-13T08:00:00Z"),
    });
  });

  it("等得最久的在前；时间解析不了按 0", () => {
    const offers = pendingOffersOf([
      inboxTaskShare("new", undefined, { created_at: "2026-11-13T09:00:00Z" }),
      inboxTaskShare("old", undefined, { created_at: "2026-11-12T09:00:00Z" }),
      inboxTaskShare("bad", undefined, { created_at: "not-a-time" }),
    ]);
    expect(offers.map((offer) => offer.shareUuid)).toEqual(["bad", "old", "new"]);
    expect(offers[0].createdAt).toBe(0);
  });

  it("同一条出现两次（翻页途中有新消息进来）只算一次", () => {
    const offers = pendingOffersOf([inboxTaskShare("a"), inboxTaskShare("b"), inboxTaskShare("a")]);
    expect(offers.map((offer) => offer.shareUuid)).toEqual(["a", "b"]);
  });
});

describe("mergeFirstPage（只读了第一页，Q-157）", () => {
  const known = [
    pendingOffer({ shareUuid: "old", createdAt: 10 }),
    pendingOffer({ shareUuid: "gone", createdAt: 20 }),
    pendingOffer({ shareUuid: "kept", createdAt: 30 }),
  ];

  it("第一页里的以第一页为准：新派来的加上，已接受 / 被撤回的消掉", () => {
    const merged = mergeFirstPage(known, [
      inboxTaskShare("fresh"),
      inboxTaskShare("kept"),
      inboxTaskShare("gone", COLLEAGUE_TASK_STATUS.accepted),
    ]);
    // 「old」不在第一页里，原样留着；整体仍是等得最久的在前。
    expect(merged.map((offer) => offer.shareUuid)).toEqual(["old", "fresh", "kept"]);
    expect(
      mergeFirstPage(known, [
        inboxTaskShare("kept", COLLEAGUE_TASK_STATUS.pending, { revoked: true }),
      ]).map((offer) => offer.shareUuid),
    ).toEqual(["old", "gone"]);
  });

  it("第一页是空的、或之前什么都不知道：各取另一边", () => {
    expect(mergeFirstPage(known, []).map((offer) => offer.shareUuid)).toEqual([
      "old",
      "gone",
      "kept",
    ]);
    expect(mergeFirstPage([], [inboxTaskShare("a")]).map((offer) => offer.shareUuid)).toEqual([
      "a",
    ]);
  });
});

describe("visibleOffers", () => {
  it("同一条转发已有待处理的待接入时不再单列；待接入处理完了就照常列", () => {
    const offers = [pendingOffer({ shareUuid: "s1" }), pendingOffer({ shareUuid: "s2" })];
    expect(offerDeeplink("s1")).toBe(`${TEAM_SHARE.deeplinkPrefix}s1`);
    const covered = intakeItem({ id: "in-s1", link: offerDeeplink("s1") });
    expect(visibleOffers(offers, [covered]).map((offer) => offer.shareUuid)).toEqual(["s2"]);
    const decided = intakeItem({ id: "in-s1", link: offerDeeplink("s1"), state: "rejected" });
    expect(visibleOffers(offers, [decided])).toHaveLength(2);
    expect(visibleOffers(offers, [])).toHaveLength(2);
  });
});

describe("offerCountByPeer", () => {
  it("按派发人数件数", () => {
    const counts = offerCountByPeer([
      pendingOffer({ shareUuid: "s1" }),
      pendingOffer({ shareUuid: "s2" }),
      pendingOffer({ shareUuid: "s3", assignerUuid: "other" }),
    ]);
    expect(counts.get(ASSIGNER_UUID)).toBe(2);
    expect(counts.get("other")).toBe(1);
    expect(offerCountByPeer([]).size).toBe(0);
  });
});

describe("待办页里的待接受任务", () => {
  const OFFER = pendingOffer({ shareUuid: "s1" });
  const ROW = offerRow(OFFER);

  it("行落在「待接入」，来源是同事，没有截止和来源链接", () => {
    expect(ROW).toMatchObject({
      kind: "offer",
      id: "s1",
      title: OFFER.title,
      source: "colleague",
      groupKey: "intake",
      dueAt: null,
      sourceLink: null,
    });
  });

  it("排在待接入组最前，页签和组头的件数都把它算上（B1）", () => {
    // 夹具默认是「我派给 Agent 的」，会算进「我派出去的」；这里要一条不是我派出去的，下面才能单看待接受行。
    const answer = issueRecord({ id: "a", status: "awaiting_answer", dispatchedBySelf: false });
    const rows = buildRows([intakeItem()], [answer], [], [OFFER]);
    expect(rows.map((row) => `${row.kind}:${row.id}`)).toEqual([
      "offer:s1",
      "intake:in-1",
      "issue:a",
    ]);
    const intake = groupRows(rows, "overview").find((group) => group.key === "intake");
    expect(intake?.rows.map((row) => row.kind)).toEqual(["offer", "intake"]);
    expect(intake?.count).toBe(2);
    // 待接入 1（宿主 pendingCount）+ 待接受 1 + 等你回答 1。
    expect(viewCounts(rows, 1).overview).toBe(3);
    // 没有待接入、只有待接受的任务时也算。
    expect(viewCounts(buildRows([], [], [], [OFFER]), 0).overview).toBe(1);
    // 「我派出去的」「已完成」不出现。
    expect(viewCounts(rows, 1)).toMatchObject({ sent: 0, done: 0 });
    // 详情弹窗的 ↑↓ 只在任务之间切换。
    expect(issueOrder(groupRows(rows, "overview"))).toEqual(["a"]);
  });

  it("行内给接受 / 拒绝，都先打开任务卡；不能改负责人", () => {
    expect(rowActionsOf(ROW)).toEqual(["accept", "reject"]);
    expect(rowActionsOf(ROW).every(opensDetail)).toBe(true);
    expect(rowEditable(ROW)).toBe(false);
  });

  it("行内按钮和弹窗里任务卡上的用同一份文案（接受 / 拒绝），不写「接入」（Q-157）", () => {
    expect(rowActionsOf(ROW).map((action) => rowActionLabelKey(ROW, action))).toEqual([
      ASSIGNEE_KEY.accept,
      ASSIGNEE_KEY.decline,
    ]);
  });

  it("各列：没有类型和负责人，提示写「接受后才进待办」，能按派发人名字搜到", () => {
    expect(issueTypeOf(ROW)).toBeNull();
    expect(rowAssigneeOf(ROW)).toEqual({ kind: "none" });
    expect(rowHintOf(ROW)).toEqual({ key: OFFER_ROW_HINT_KEY });
    expect(rowSearchText(ROW, t, () => undefined)).toContain("陈思远");
  });
});

describe("角标与快捷面板", () => {
  it("待办角标把待接受的任务算上，负数按 0", () => {
    expect(todoCount(1, 2, 0, 3)).toBe(6);
    expect(todoCount(0, 0, 0, 1)).toBe(1);
    expect(todoCount(1, 2, 0, -1)).toBe(3);
    expect(todoCount(1, 2)).toBe(3);
  });

  it("快捷面板「待接入」里先列待接受的任务，件数一起算", () => {
    const groups = quickGroups(
      [intakeItem({ id: "in-a" })],
      [],
      undefined,
      [],
      [pendingOffer({ shareUuid: "s1" }), pendingOffer({ shareUuid: "s2" })],
    );
    expect(groups.map((group) => group.id)).toEqual(["intake"]);
    expect(groups[0].total).toBe(3);
    expect(groups[0].rows.map(quickRowId)).toEqual(["s1", "s2", "in-a"]);
    expect(groups[0].rows[0].kind).toBe("offer");
    // 只有待接受的任务时这一类也出现。
    expect(quickGroups([], [], undefined, [], [pendingOffer()])[0]).toMatchObject({
      id: "intake",
      total: 1,
    });
  });

  it("快捷面板里待接受任务的按钮写「接受」（和任务卡同一份），外部待接入仍写「接入」（Q-157）", () => {
    const [group] = quickGroups([intakeItem({ id: "in-a" })], [], undefined, [], [pendingOffer()]);
    expect(group.rows.map((row) => quickActionKey(group.id, row))).toEqual([
      ASSIGNEE_KEY.accept,
      "issues.quick.action.intake",
    ]);
  });
});
