/**
 * Q267：负责人是我自己时详情不显示授权，其余负责人照常显示。
 * 详情稿 v13 起这一组在右栏，标签是「授权上限」。
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { IssueDetail, IssueRecord } from "../../generated/commands";

// 详情里「运行命令」那一行会订阅宿主事件（useExecCapState）；测试环境没有宿主，订阅换成空实现。
vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import { initI18n } from "../../i18n";
import { IssueDetailPanel } from "./IssueDetailPanel";
import { issueRecord } from "./issueTestFixtures";

const MANDATE_TITLE = "授权上限";

function detailOf(issue: IssueRecord): IssueDetail {
  return { issue, links: [], history: [], mandate: null };
}

/** 同事负责（宿主新加的负责人种类，generated 还没有这个字面量）。 */
function colleagueIssue(): IssueRecord {
  return {
    ...issueRecord({ assigneeThreadId: null, status: "idle" }),
    assigneeKind: "colleague",
  } as unknown as IssueRecord;
}

describe("IssueDetailPanel：授权一栏", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("本人负责时不显示", () => {
    render(
      <IssueDetailPanel
        detail={detailOf(issueRecord({ assigneeKind: "self", assigneeThreadId: null }))}
      />,
    );
    expect(screen.queryByTestId("issue-detail-mandate")).toBeNull();
    expect(screen.queryByText(MANDATE_TITLE)).toBeNull();
  });

  it("同事负责时照常显示", () => {
    render(<IssueDetailPanel detail={detailOf(colleagueIssue())} />);
    expect(screen.getByTestId("issue-detail-mandate")).toBeTruthy();
    expect(screen.getByText(MANDATE_TITLE)).toBeTruthy();
  });

  it("Agent 负责时照常显示", () => {
    render(<IssueDetailPanel detail={detailOf(issueRecord({ status: "idle", phase: "ended" }))} />);
    expect(screen.getByText(MANDATE_TITLE)).toBeTruthy();
  });
});
