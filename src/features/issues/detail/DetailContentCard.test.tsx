/**
 * 详情左侧卡片的「关联」里的执行对话：平时从底部步骤条右侧打开；步骤条不显示时（任务已结束）在
 * 「关联」里补一条，关联里已经有同一个对话时不重复。
 */
import { beforeAll, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import type { IssueDetail, IssueLink, IssueRecord } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { issueRecord } from "../issueTestFixtures";
import { DETAIL_TEST_ID } from "./detailConstants";
import { DetailContentCard } from "./DetailContentCard";

const ENDED = issueRecord({ status: "ended", phase: "ended" });

function renderCard(issue: IssueRecord, links: IssueLink[] = []) {
  const detail: IssueDetail = { issue, links, history: [], mandate: null };
  return render(<DetailContentCard detail={detail} />);
}

describe("DetailContentCard：执行对话", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("已结束、有执行对话：关联里补一条「对话」", () => {
    renderCard(ENDED);
    expect(screen.getByTestId(DETAIL_TEST_ID.execThread).textContent).toMatch(/^对话 ·/);
  });

  it("还在进行的不补（步骤条上有入口）", () => {
    renderCard(issueRecord());
    expect(screen.getByTestId(DETAIL_TEST_ID.card)).toBeTruthy();
    expect(screen.queryByTestId(DETAIL_TEST_ID.execThread)).toBeNull();
  });

  it("关联里已经有这个对话时不重复", () => {
    renderCard(ENDED, [{ kind: "thread", value: "thread-exec", deleted: false }]);
    expect(screen.getAllByTestId("issue-link")).toHaveLength(1);
    expect(screen.queryByTestId(DETAIL_TEST_ID.execThread)).toBeNull();
  });

  it("没有执行对话、也没有正文和关联时整张卡片不显示", () => {
    const bare = issueRecord({
      assigneeKind: "self",
      assigneeThreadId: null,
      acceptance: "",
      status: "ended",
      phase: "ended",
    });
    renderCard(bare);
    expect(screen.queryByTestId(DETAIL_TEST_ID.card)).toBeNull();
  });
});
