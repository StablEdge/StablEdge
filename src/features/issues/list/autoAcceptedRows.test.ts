/**
 * 「已自动接收」子段的纯逻辑：哪些单进子段、怎么去重、件数口径不变、行上给什么操作和提示，
 * 以及来源标签的细分写法。组件渲染见 `AutoAcceptedSection.test.tsx`。
 */
import { describe, expect, it } from "vitest";
import type { IntakeItem, IssueRecord } from "../../../generated/commands";
import { pendingOffer } from "../colleague/pendingOfferTestFixtures";
import {
  agentIntakeItem,
  intakeItem,
  intakeListing,
  quietIntakeItem,
} from "../intake/intakeTestFixtures";
import { notifyPendingCount } from "../intake/notifyQuiet";
import { issueRecord } from "../issueTestFixtures";
import { recentAutoAccepted } from "../pending/autoAccepted";
import { pendingDecisionCount, pendingItemsOf } from "../pending/pendingItem";
import { AUTO_ACCEPTED_WINDOW_MS } from "../pending/pendingItemConstants";
import {
  autoAcceptedIntake,
  colleagueRequestIntake,
  colleagueShareIntake,
  PENDING_NOW,
} from "../pending/pendingItemTestFixtures";
import { todoCount } from "../quick/todoCount";
import { AUTO_ACCEPTED_KEY } from "./autoAcceptedConstants";
import type { SourceTagKey } from "./filterConstants";
import {
  autoAcceptedIssueId,
  buildRows,
  groupRows,
  intakeRow,
  isAutoAcceptedRow,
  issueRow,
  splitQuietRows,
  viewCounts,
  type IssueListRow,
} from "./groupRows";
import { opensDetail, primaryRowAction, rowActionLabelKey, rowActionsOf } from "./rowActions";
import { rowHintOf } from "./rowColumns";
import { sourceLabelKey } from "./sourceLabel";

const PENDING = intakeItem({ id: "in-1", title: "成员来的请求" });
const QUIET = quietIntakeItem({ id: "in-q", title: "陌生人来的请求" });
/** 一小时前自动接收，宿主已建任务 `iss-auto`。 */
const AUTO = autoAcceptedIntake();
const OFFER = pendingOffer();
const MINUTE_MS = 60_000;
/** 保留期的最后一刻。 */
const EDGE_AT = PENDING_NOW - AUTO_ACCEPTED_WINDOW_MS;
const S = "issues.list.source";

const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id);
const recentIds = (items: readonly IntakeItem[]) => ids(recentAutoAccepted(items, PENDING_NOW));

function intakeGroupOf(rows: readonly IssueListRow[]) {
  return groupRows(rows, "overview").find((group) => group.key === "intake")!;
}

describe("哪些单进「已自动接收」子段（recentAutoAccepted）", () => {
  it("只要规则自动接收的；本人点接受的、还在等处理的不算", () => {
    const mine = autoAcceptedIntake({ id: "in-self", decidedBy: "self" });
    expect(recentIds([PENDING, mine, AUTO])).toEqual(["in-auto"]);
  });

  it("只留保留期内的：正好到期的还在，再早的不列；没有接收时间的不列", () => {
    const edge = autoAcceptedIntake({ id: "in-edge", decidedAt: EDGE_AT });
    const old = autoAcceptedIntake({ id: "in-old", decidedAt: EDGE_AT - 1 });
    const undated = autoAcceptedIntake({ id: "in-undated", decidedAt: null });
    expect(recentIds([old, edge, undated])).toEqual(["in-edge"]);
  });

  it("折叠的外部单不列；最近接收的排在前面", () => {
    const quiet = quietIntakeItem(autoAcceptedIntake({ id: "in-quiet-auto" }));
    const newest = autoAcceptedIntake({ id: "in-new", decidedAt: PENDING_NOW - MINUTE_MS });
    expect(recentIds([AUTO, quiet, newest])).toEqual(["in-new", "in-auto"]);
  });
});

describe("合并列表里的已自动接收行（buildRows / splitQuietRows）", () => {
  it("排在待处理的后面，带标记；「显示全部」时同一条只留子段那一行", () => {
    const rows = buildRows([PENDING, AUTO], [], [], [OFFER], [AUTO]);
    expect(ids(rows)).toEqual(["share-1", "in-1", "in-auto"]);
    expect(rows.map(isAutoAcceptedRow)).toEqual([false, false, true]);
  });

  it("不传自动接收的单时和原来一样：已接受的单是普通行，不带标记", () => {
    const rows = buildRows([PENDING, AUTO], []);
    expect(ids(rows)).toEqual(["in-1", "in-auto"]);
    expect(rows.some(isAutoAcceptedRow)).toBe(false);
  });

  it("一组的行拆成三份：照常显示的、已自动接收的、折叠的，各自保持原顺序", () => {
    const split = splitQuietRows(buildRows([PENDING, QUIET], [], [], [OFFER], [AUTO]));
    expect(ids(split.shown)).toEqual(["share-1", "in-1"]);
    expect(ids(split.autoAccepted)).toEqual(["in-auto"]);
    expect(ids(split.quiet)).toEqual(["in-q"]);
  });
});

describe("件数口径不因已自动接收的单变化", () => {
  const without = buildRows([PENDING], [], [], [OFFER]);
  const withAuto = buildRows([PENDING], [], [], [OFFER], [AUTO]);
  /** 宿主的待处理件数只数待处理的，自动接收的单不在里面。 */
  const intakePending = notifyPendingCount(intakeListing([PENDING, AUTO]));

  it("待接入组的件数、页签件数都不含它", () => {
    expect(intakeGroupOf(withAuto).rows).toHaveLength(3);
    expect(intakeGroupOf(withAuto).count).toBe(2);
    expect(intakeGroupOf(withAuto).count).toBe(intakeGroupOf(without).count);
    expect(viewCounts(withAuto, intakePending)).toEqual(viewCounts(without, intakePending));
    expect(viewCounts(withAuto, intakePending).overview).toBe(2);
  });

  it("和「待接受」统一条目、侧栏角标是同一个数", () => {
    const items = pendingItemsOf({
      offers: [OFFER],
      intake: [PENDING, AUTO],
      issues: [],
      now: PENDING_NOW,
    });
    expect(items).toHaveLength(3);
    expect(pendingDecisionCount(items)).toBe(intakeGroupOf(withAuto).count);
    expect(todoCount(intakePending, 0, 0, 1)).toBe(intakeGroupOf(withAuto).count);
  });
});

describe("已自动接收行上的操作和提示", () => {
  const row = buildRows([], [], [], [], [AUTO])[0];

  it("只给「查看任务」，不用主按钮、不开待接入详情，对应宿主建好的那条任务", () => {
    expect(autoAcceptedIssueId(row)).toBe("iss-auto");
    expect(rowActionsOf(row)).toEqual(["openTask"]);
    expect(opensDetail("openTask")).toBe(false);
    expect(rowActionLabelKey(row, "openTask")).toBe("issues.list.action.openTask");
    expect(primaryRowAction(rowActionsOf(row))).toBeNull();
  });

  it("其他行的主按钮不变：第一个操作；没有操作时没有主按钮", () => {
    expect(primaryRowAction(["accept", "reject"])).toBe("accept");
    expect(primaryRowAction(rowActionsOf(intakeRow(PENDING)))).toBe("accept");
    expect(primaryRowAction([])).toBeNull();
  });

  it("宿主没带出任务 id 时不给操作；没标记的已接受行照旧", () => {
    const orphan = buildRows([], [], [], [], [autoAcceptedIntake({ issueId: null })])[0];
    expect(isAutoAcceptedRow(orphan)).toBe(true);
    expect(autoAcceptedIssueId(orphan)).toBeNull();
    expect(rowActionsOf(orphan)).toEqual([]);
    const plain = intakeRow(AUTO);
    expect(autoAcceptedIssueId(plain)).toBeNull();
    expect(rowActionsOf(plain)).toEqual([]);
    expect(rowHintOf(plain)).toBeNull();
  });

  it("提示写明是规则接的、任务已经建好", () => {
    expect(rowHintOf(row)).toEqual({ key: AUTO_ACCEPTED_KEY.hint });
  });
});

describe("来源标签的细分写法（sourceLabelKey）", () => {
  function intakeLabel(item: IntakeItem, tag: SourceTagKey) {
    return sourceLabelKey(intakeRow(item), tag);
  }
  function issueLabel(source: IssueRecord["source"], tag: SourceTagKey) {
    return sourceLabelKey(issueRow(issueRecord({ source })), tag);
  }

  it("同事来的三种分开写：派来的任务、请求、加入待办", () => {
    const offer = buildRows([], [], [], [OFFER])[0];
    expect(sourceLabelKey(offer, "colleague")).toBe(`${S}.colleagueTask`);
    expect(intakeLabel(colleagueRequestIntake(), "colleague")).toBe(`${S}.colleagueRequest`);
    expect(intakeLabel(colleagueShareIntake(), "colleague")).toBe(`${S}.colleagueShare`);
  });

  it("Agent 提出的写「Agent 提议」；外部来源和已经是任务的仍按来源类别写", () => {
    expect(intakeLabel(agentIntakeItem(), "agent")).toBe(`${S}.agentProposal`);
    expect(intakeLabel(PENDING, "github")).toBe(`${S}.github`);
    expect(issueLabel("colleague", "colleague")).toBe(`${S}.colleague`);
    expect(issueLabel("agent", "agent")).toBe(`${S}.agent`);
  });
});
