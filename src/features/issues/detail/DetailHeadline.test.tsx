/** 详情标题旁的两样：状态标签（状态名、底色、悬停说明，逾期接在说明后面）和来源（「X 派发」/「自建」）。 */
import { beforeAll, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import type { IssueRecord } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { colleagueInfoOf } from "../colleague/kindGuards";
import { receivedIssue } from "../colleague/receivedTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import { declinedBackIssue } from "../pending/pendingItemTestFixtures";
import { DETAIL_STATUS_TONE_CLASS, DETAIL_TEST_ID } from "./detailConstants";
import { DetailHeadline } from "./DetailHeadline";

const DAY = 86_400_000;
const NOW = Date.now();
const REVIEW_HINT = "已交付或有越档动作在等你批准";
const DECLINED_BACK_HINT = "同事拒绝了，任务回到你手上，可以改派、交给 Agent 或自己做";

function status(): HTMLElement {
  return screen.getByTestId(DETAIL_TEST_ID.status);
}

describe("DetailHeadline", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("状态名在标签里，说明句在悬停提示里；自己建的写「自建」", () => {
    render(<DetailHeadline issue={issueRecord()} now={NOW} />);
    expect(status().textContent).toBe("进行中");
    expect(status().getAttribute("title")).toBe("执行者正在处理");
    expect(status().className).toContain(DETAIL_STATUS_TONE_CLASS.neutral);
    expect(screen.getByTestId(DETAIL_TEST_ID.origin).textContent).toBe("自建");
  });

  it("等我处理的用提示色，逾期接在说明后面", () => {
    const issue = issueRecord({ status: "awaiting_review", dueAt: NOW - 2 * DAY });
    render(<DetailHeadline issue={issue} now={NOW} />);
    // Agent 已交付、不是越档待批：v13e 起显示「待验收」（越档待批才是宿主的「等我审」）。
    expect(status().textContent).toBe("待验收");
    expect(status().getAttribute("title")).toBe(`${REVIEW_HINT} · 已逾期 2 天`);
    expect(status().className).toContain(DETAIL_STATUS_TONE_CLASS.info);
  });

  it("卡住的用警示色；已结束的不提逾期", () => {
    const stuck = render(<DetailHeadline issue={issueRecord({ status: "stuck" })} now={NOW} />);
    expect(status().className).toContain(DETAIL_STATUS_TONE_CLASS.warning);
    stuck.unmount();
    const ended = issueRecord({ status: "ended", phase: "ended", dueAt: NOW - 2 * DAY });
    render(<DetailHeadline issue={ended} now={NOW} />);
    expect(status().getAttribute("title")).not.toContain("逾期");
  });

  it("被同事拒绝退回的：状态写「待处理」不写「已拒绝」，警示色，说明写回到我手上", () => {
    render(<DetailHeadline issue={declinedBackIssue()} now={NOW} />);
    expect(status().textContent).toBe("待处理");
    expect(status().getAttribute("title")).toBe(DECLINED_BACK_HINT);
    expect(status().className).toContain(DETAIL_STATUS_TONE_CLASS.warning);
  });

  it("同事派来的写派发人，没有名字时写「同事」", () => {
    const named = render(<DetailHeadline issue={receivedIssue("accepted")} now={NOW} />);
    expect(screen.getByTestId(DETAIL_TEST_ID.origin).textContent).toBe("Alice 派发");
    named.unmount();
    const received = receivedIssue("accepted");
    const info = colleagueInfoOf(received);
    if (!info) throw new Error("样例没有派任务映射");
    const nameless = { ...received, colleague: { ...info, assigneeDisplay: "" } } as IssueRecord;
    render(<DetailHeadline issue={nameless} now={NOW} />);
    expect(screen.getByTestId(DETAIL_TEST_ID.origin).textContent).toBe("同事 派发");
  });

  it("待接入接进来的不写来源", () => {
    render(<DetailHeadline issue={issueRecord({ intakeId: "intake-1" })} now={NOW} />);
    expect(screen.queryByTestId(DETAIL_TEST_ID.origin)).toBeNull();
  });
});
