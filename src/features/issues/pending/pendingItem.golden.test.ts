/**
 * 「待接受」统一条目前后端同一口径：前端 `pendingItemsOf`（待办页合并列表）与宿主 `issue list_inbox`
 * 读同一份金样，用例说明见金样文件的 `comment`。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { IntakeItem, IssueColleagueInfo, IssueRecord } from "../../../generated/commands";
import type { PendingOffer } from "../colleague/pendingOffers";
import { pendingItemsOf, type PendingItem } from "./pendingItem";
import { AUTO_ACCEPTED_WINDOW_MS, PENDING_SOURCE, PENDING_STATE } from "./pendingItemConstants";

const GOLDEN = "src-tauri/tests/fixtures/issue_pending_item_cases.json";

interface GoldenIssue {
  patch?: Partial<IssueRecord>;
  colleaguePatch?: Partial<IssueColleagueInfo>;
}

interface GoldenCase {
  name: string;
  offers?: PendingOffer[];
  intake?: Partial<IntakeItem>[];
  issues?: GoldenIssue[];
  expected: PendingItem[];
}

interface Golden {
  now: number;
  autoAcceptedWindowMs: number;
  intakeBase: IntakeItem;
  issueBase: IssueRecord & { colleague: IssueColleagueInfo };
  cases: GoldenCase[];
}

const golden = JSON.parse(readFileSync(resolve(GOLDEN), "utf8")) as Golden;

function intakeOf(patch: Partial<IntakeItem>): IntakeItem {
  return { ...golden.intakeBase, ...patch };
}

function issueOf(item: GoldenIssue): IssueRecord {
  const colleague = { ...golden.issueBase.colleague, ...item.colleaguePatch };
  return { ...golden.issueBase, ...item.patch, colleague };
}

function itemsOf(item: GoldenCase): PendingItem[] {
  return pendingItemsOf({
    offers: item.offers ?? [],
    intake: (item.intake ?? []).map(intakeOf),
    issues: (item.issues ?? []).map(issueOf),
    now: golden.now,
  });
}

const expectedItems = golden.cases.flatMap((item) => item.expected);

describe("待接受条目：与宿主 list_inbox 共用金样", () => {
  it("保留期与金样写的一致", () => {
    expect(AUTO_ACCEPTED_WINDOW_MS).toBe(golden.autoAcceptedWindowMs);
  });

  it("金样覆盖全部来源和两种状态", () => {
    const sources = new Set(expectedItems.map((item) => item.source));
    const states = new Set(expectedItems.map((item) => item.state));
    expect([...sources].sort()).toEqual(Object.values(PENDING_SOURCE).sort());
    expect([...states].sort()).toEqual(Object.values(PENDING_STATE).sort());
  });

  it("同事派来的任务在金样里没有一条是自动接收的", () => {
    const tasks = expectedItems.filter((item) => item.source === PENDING_SOURCE.colleagueTask);
    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.every((item) => item.state === PENDING_STATE.pending)).toBe(true);
  });

  it("金样里带「自动模式下会接收」的条目至少有一条，而且都还等我处理", () => {
    const would = expectedItems.filter((item) => item.wouldAccept);
    expect(would.length).toBeGreaterThan(0);
    expect(would.every((item) => item.state === PENDING_STATE.pending)).toBe(true);
  });

  it("金样的样例底板默认没记「会接收」，带不带由各用例自己写明", () => {
    expect(golden.intakeBase.wouldAccept).toBe(false);
  });

  it.each(golden.cases.map((item) => [item.name, item] as const))("%s", (_name, item) => {
    // 严格相等：没写的可选字段必须是不带，而不是带一个空值。
    expect(itemsOf(item)).toStrictEqual(item.expected);
  });
});
