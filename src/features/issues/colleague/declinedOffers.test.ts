import { describe, expect, it } from "vitest";
import type { ShareListItem } from "../../../generated/commands";
import { declinedOffersOf, mergeDeclinedFirstPage } from "./declinedOffers";
import { ASSIGNER_UUID, inboxTaskShare } from "./pendingOfferTestFixtures";
import { COLLEAGUE_TASK_STATUS } from "./taskActionConstants";

const DECLINED = COLLEAGUE_TASK_STATUS.declined;

type TaskState = NonNullable<ShareListItem["task"]>;

function declinedShare(
  uuid: string,
  statusAt: string | null,
  extra: Partial<TaskState> = {},
): ShareListItem {
  const item = inboxTaskShare(uuid, DECLINED);
  const task: TaskState = { ...item.task!, status_at: statusAt, ...extra };
  return { ...item, task };
}

describe("declinedOffersOf", () => {
  it("keeps only declined task shares, latest declined first", () => {
    const items = [
      inboxTaskShare("p", COLLEAGUE_TASK_STATUS.pending),
      inboxTaskShare("a", COLLEAGUE_TASK_STATUS.accepted),
      inboxTaskShare("c", COLLEAGUE_TASK_STATUS.cancelled),
      declinedShare("d1", "2026-11-20T08:00:00Z"),
      declinedShare("d2", "2026-11-22T08:00:00Z"),
    ];
    const offers = declinedOffersOf(items);
    expect(offers.map((offer) => offer.shareUuid)).toEqual(["d2", "d1"]);
    expect(offers[0]).toMatchObject({
      title: "task-d2",
      assignerUuid: ASSIGNER_UUID,
      assignerName: "陈思远",
      declinedAt: Date.parse("2026-11-22T08:00:00Z"),
      createdAt: Date.parse("2026-11-13T08:00:00Z"),
      revoked: false,
    });
  });

  it("keeps withdrawn ones and falls back to the sent time without status_at", () => {
    const item = { ...declinedShare("d", null), revoked: true };
    const [offer] = declinedOffersOf([item]);
    expect(offer).toMatchObject({ revoked: true, declinedAt: Date.parse(item.created_at) });
  });

  it("reads reason and the suggested person's name (UB v0.1.269), old UB has no name", () => {
    const fresh = declinedShare("n", "2026-11-22T08:00:00Z", {
      reason: "  不是我负责的区域 ",
      suggest_user_uuid: "u-3",
      suggest_user: { user_uuid: "u-3", display_name: "钱十一" },
    });
    const old = declinedShare("o", "2026-11-21T08:00:00Z", { suggest_user_uuid: "u-3" });
    const [n, o] = declinedOffersOf([fresh, old]);
    expect(n).toMatchObject({ reason: "不是我负责的区域", suggestName: "钱十一" });
    expect(o).toMatchObject({ reason: "", suggestName: "" });
  });

  it("lists a share only once when paging repeats it", () => {
    const item = declinedShare("d", "2026-11-22T08:00:00Z");
    expect(declinedOffersOf([item, item])).toHaveLength(1);
  });
});

describe("mergeDeclinedFirstPage", () => {
  it("trusts the first page and keeps known ones beyond it", () => {
    const known = declinedOffersOf([
      declinedShare("old", "2026-11-01T08:00:00Z"),
      declinedShare("moved", "2026-11-10T08:00:00Z"),
    ]);
    // 「moved」在第一页里已经不是 declined（数据被更正），以第一页为准；「old」不在第一页，留着。
    const firstPage = [
      inboxTaskShare("moved", COLLEAGUE_TASK_STATUS.cancelled),
      declinedShare("new", "2026-11-22T08:00:00Z"),
    ];
    const merged = mergeDeclinedFirstPage(known, firstPage);
    expect(merged.map((offer) => offer.shareUuid)).toEqual(["new", "old"]);
  });
});
