/**
 * 「待接受」组的顺序和被拒绝退回那一行的状态、提示（用户 11-19 定，按稿）：要我处理的行不分种类，
 * 统一按等待时间排，等得最久的在最前；状态列写「待处理」；提示句写「拒绝原因：」加对方写的原因。
 */
import { describe, expect, it } from "vitest";
import type { IssueRecord } from "../../../generated/commands";
import enPages from "../../../i18n/locales/en-US/pages.json";
import zhPages from "../../../i18n/locales/zh-CN/pages.json";
import { boardColumns, columnRows } from "../board/boardLogic";
import { taskStatusView } from "../colleague/assignerStatus";
import { pendingOffer } from "../colleague/pendingOfferTestFixtures";
import { intakeItem, quietIntakeItem } from "../intake/intakeTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import { autoAcceptedIntake, declinedBackIssue } from "../pending/pendingItemTestFixtures";
import { DECLINED_BACK_KEY } from "./declinedBackConstants";
import { buildRows, groupRows, intakeRow, issueOrder, issueRow } from "./groupRows";
import { rowStatusView } from "./rowColumns";
import { waitingFirst, waitingSince } from "./waitOrder";

const ZH = zhPages as Record<string, string>;
const EN = enPages as Record<string, string>;
const REASON_PLACEHOLDER = "{{reason}}";

const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);

/** 被拒绝退回的任务，对方在 `statusAt` 拒绝；任务本身的更新时间另给，用来确认不按它排。 */
function declinedAt(id: string, statusAt: number, updatedAt = statusAt): IssueRecord {
  const issue = declinedBackIssue(id);
  return { ...issue, updatedAt, colleague: issue.colleague && { ...issue.colleague, statusAt } };
}

function intakeGroup(rows: ReturnType<typeof buildRows>) {
  return groupRows(rows, "overview").find((group) => group.key === "intake")!;
}

const OFFER_OLD = pendingOffer({ shareUuid: "offer-old", createdAt: 100 });
const OFFER_NEW = pendingOffer({ shareUuid: "offer-new", createdAt: 400 });
const INTAKE_OLDEST = intakeItem({ id: "in-oldest", createdAt: 50 });
const INTAKE_MID = intakeItem({ id: "in-mid", createdAt: 300 });
const DECLINED = declinedAt("iss-declined", 200);

describe("「待接受」组：要我处理的行统一按等待时间排", () => {
  it("派来的任务、待接入的单、被拒绝退回的任务不分种类，等得最久的在最前", () => {
    const rows = buildRows([INTAKE_MID, INTAKE_OLDEST], [DECLINED], [], [OFFER_NEW, OFFER_OLD]);
    const group = intakeGroup(rows);
    expect(ids(group.rows)).toEqual([
      "in-oldest",
      "offer-old",
      "iss-declined",
      "in-mid",
      "offer-new",
    ]);
    expect(group.count).toBe(5);
  });

  it("被拒绝退回的按对方拒绝的时间算，不按任务后来的更新时间", () => {
    const declined = declinedAt("iss-declined", 200, 900);
    expect(waitingSince(issueRow(declined))).toBe(200);
    expect(waitingSince(intakeRow(INTAKE_MID))).toBe(300);
    const group = intakeGroup(buildRows([INTAKE_MID], [declined]));
    expect(ids(group.rows)).toEqual(["iss-declined", "in-mid"]);
  });

  it("等待时间相同的保持原来的先后：派来的任务、待接入的单、被拒绝退回的任务", () => {
    const sameTime = buildRows(
      [intakeItem({ id: "in-a", createdAt: 100 }), intakeItem({ id: "in-b", createdAt: 100 })],
      [declinedAt("iss-declined", 100)],
      [],
      [OFFER_OLD],
    );
    expect(ids(intakeGroup(sameTime).rows)).toEqual(["offer-old", "in-a", "in-b", "iss-declined"]);
  });

  it("已处理、已折叠、已自动接收的不参与排序，原样跟在后面，也不计入件数", () => {
    const done = intakeItem({ id: "in-done", state: "accepted", issueId: "x", createdAt: 10 });
    const quiet = quietIntakeItem({ id: "in-quiet", createdAt: 5 });
    const auto = autoAcceptedIntake();
    const rows = buildRows([done, quiet, INTAKE_MID, INTAKE_OLDEST], [], [], [], [auto]);
    const group = intakeGroup(rows);
    expect(ids(group.rows)).toEqual(["in-oldest", "in-mid", "in-done", "in-quiet", auto.id]);
    expect(group.count).toBe(2);
  });

  it("别的组顺序不变：仍是最近更新的在前", () => {
    const early = issueRecord({ id: "rev-early", status: "awaiting_review", updatedAt: 100 });
    const late = issueRecord({ id: "rev-late", status: "awaiting_review", updatedAt: 500 });
    const groups = groupRows(buildRows([], [early, late]), "overview");
    expect(ids(groups.find((group) => group.key === "review")!.rows)).toEqual([
      "rev-late",
      "rev-early",
    ]);
  });

  it("看板的「待接受」列和详情里 ↑↓ 的顺序跟列表一致", () => {
    const older = declinedAt("iss-older", 150);
    const rows = buildRows([INTAKE_MID, INTAKE_OLDEST], [DECLINED, older], [], [OFFER_NEW]);
    const groups = groupRows(rows, "overview");
    const expected = ["in-oldest", "iss-older", "iss-declined", "in-mid", "offer-new"];
    expect(ids(intakeGroup(rows).rows)).toEqual(expected);
    const intakeColumn = boardColumns(groups, "overview", null).find(
      (column) => column.key === "intake",
    )!;
    expect(ids(columnRows(intakeColumn))).toEqual(expected);
    expect(issueOrder(groups)).toEqual(["iss-older", "iss-declined"]);
  });
});

describe("waitingFirst", () => {
  const rows = [intakeRow(INTAKE_MID), intakeRow(INTAKE_OLDEST), issueRow(DECLINED)];

  it("只排判为真的行，其余的保持原来的先后跟在后面；不改传入的数组", () => {
    const before = ids(rows);
    const sorted = waitingFirst(rows, (row) => row.kind === "intake");
    expect(ids(sorted)).toEqual(["in-oldest", "in-mid", "iss-declined"]);
    expect(ids(waitingFirst(rows, () => false))).toEqual(before);
    expect(ids(rows)).toEqual(before);
  });
});

describe("被拒绝退回的行：状态列和提示句", () => {
  // 原断言：详情标题旁（taskStatusView）仍写「已拒绝」，labelKey 为
  // `${ASSIGNEE_KEY.statusPrefix}${COLLEAGUE_TASK_STATUS.declined}`。
  // 用户 11-19 后来定：详情标题旁也写「待处理」，和状态列同一个口径；详情里的实际文字见
  // detail/DetailHeadline.test.tsx。
  it("状态列写「待处理」，图标不变；详情标题旁同一个口径", () => {
    const issue = declinedBackIssue();
    expect(rowStatusView(issueRow(issue))).toEqual({
      glyph: "stuck",
      labelKey: DECLINED_BACK_KEY.status,
    });
    expect(taskStatusView(issue)).toEqual(rowStatusView(issueRow(issue)));
  });

  it("别的任务行状态列不变", () => {
    const running = issueRecord({ id: "run", status: "running" });
    expect(rowStatusView(issueRow(running))).toEqual(taskStatusView(running));
  });

  it("文案：状态写「待处理」；提示句带「拒绝原因：」前缀和原因占位", () => {
    expect(ZH[DECLINED_BACK_KEY.status]).toBe("待处理");
    expect(ZH[DECLINED_BACK_KEY.reason]).toBe(`拒绝原因：${REASON_PLACEHOLDER}`);
    expect(EN[DECLINED_BACK_KEY.status]).toBe("Needs action");
    expect(EN[DECLINED_BACK_KEY.reason]).toBe(`Reason for declining: ${REASON_PLACEHOLDER}`);
  });
});
