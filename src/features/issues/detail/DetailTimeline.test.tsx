/**
 * 详情正文里的时间线（待办历史 F2）：直接显示，不用点按钮；每条写「谁 做了什么」，正文另起一段；
 * 「只看状态」藏起过程记录；先显示一页，「查看更早的」再加；长正文折叠；定位的那条高亮展开并切回「全部」。
 */
import { beforeAll, describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { IssueDetail, IssueHistoryEntry } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { receivedIssue } from "../colleague/receivedTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import { DetailTimeline } from "./DetailTimeline";
import { TIMELINE_FOLD_CHARS, TIMELINE_PAGE, TIMELINE_TEST_ID } from "./timelineConstants";

const AT = 1_700_000_000_000;

function entry(id: string, actor: string, kind: string, text: string): IssueHistoryEntry {
  return { id, at: AT, actor, kind, text };
}

function detailOf(history: IssueHistoryEntry[], issue = issueRecord()): IssueDetail {
  return { issue, links: [], history, mandate: null };
}

const items = () => within(screen.getByTestId("issue-history")).getAllByRole("listitem");

describe("DetailTimeline", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("直接显示条数和每一条，第一行「谁 做了什么」，正文另起一段", () => {
    const history = [
      entry("h2", "agent:thread-exec", "submitted", "三张截图都换好了"),
      entry("h1", "self", "created", "修一下登录"),
    ];
    render(<DetailTimeline detail={detailOf(history)} />);
    const section = screen.getByTestId(TIMELINE_TEST_ID.section);
    expect(section.querySelector("h4")?.textContent).toMatch(/^时间线.*2/);
    const [first, second] = items();
    expect(first.textContent).toMatch(/^Agent 交付/);
    expect(first.querySelector("p")?.textContent).toBe("三张截图都换好了");
    expect(second.textContent).toMatch(/^我 创建/);
  });

  it("宿主写的条目不写「谁」，同事按派任务映射写名字", () => {
    const history = [
      entry("h2", "host", "note", "宿主记的一条"),
      entry("h1", "colleague:alice", "note", "对方留的备注"),
    ];
    render(<DetailTimeline detail={detailOf(history, receivedIssue("accepted"))} />);
    const [byHost, byColleague] = items();
    expect(byHost.querySelector("b")).toBeNull();
    expect(byHost.textContent).toMatch(/^备注/);
    expect(byColleague.querySelector("b")?.textContent).toBe("Alice ");
  });

  it("只看状态时藏起补充、备注和 Agent 的执行进展", () => {
    const history = [
      entry("h4", "self", "ended", "completed"),
      entry("h3", "agent:t", "status", "开始执行"),
      entry("h2", "self", "supplement", "补一句"),
      entry("h1", "self", "created", "x"),
    ];
    render(<DetailTimeline detail={detailOf(history)} />);
    expect(items()).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "只看状态" }));
    expect(items().map((li) => li.textContent)).toEqual([
      expect.stringMatching(/^我 结束 · 已完成/),
      expect.stringMatching(/^我 创建/),
    ]);
  });

  it("先显示一页，「查看更早的」再加一页", () => {
    const total = TIMELINE_PAGE + 3;
    const history = Array.from({ length: total }, (_, i) =>
      entry(`h${i}`, "self", "note", `第${i}条`),
    );
    render(<DetailTimeline detail={detailOf(history)} />);
    expect(items()).toHaveLength(TIMELINE_PAGE);
    const more = screen.getByTestId(TIMELINE_TEST_ID.more);
    expect(more.textContent).toMatch(/3/);
    fireEvent.click(more);
    expect(items()).toHaveLength(total);
    expect(screen.queryByTestId(TIMELINE_TEST_ID.more)).toBeNull();
  });

  it("长正文先折叠，点「展开」看全文", () => {
    const long = "很".repeat(TIMELINE_FOLD_CHARS + 1);
    render(<DetailTimeline detail={detailOf([entry("h1", "colleague:x", "status", long)])} />);
    const note = items()[0].querySelector("p") as HTMLElement;
    expect(note.className).toMatch(/line-clamp-2/);
    fireEvent.click(within(note).getByRole("button", { name: "展开" }));
    expect(note.className).not.toMatch(/line-clamp-2/);
  });

  it("定位的那条：在第一页之外也画出来，高亮并展开，模式切回全部", () => {
    const history = Array.from({ length: TIMELINE_PAGE + 5 }, (_, i) =>
      entry(
        `h${i}`,
        "self",
        "note",
        i === TIMELINE_PAGE + 2 ? "很".repeat(TIMELINE_FOLD_CHARS + 1) : "x",
      ),
    );
    const { rerender } = render(<DetailTimeline detail={detailOf(history)} />);
    fireEvent.click(screen.getByRole("button", { name: "只看状态" }));
    rerender(
      <DetailTimeline
        detail={detailOf(history)}
        anchorId={`h${TIMELINE_PAGE + 2}`}
        anchorSeq={1}
      />,
    );
    expect(items()).toHaveLength(TIMELINE_PAGE + 3);
    const anchor = screen.getByTestId(TIMELINE_TEST_ID.anchor);
    expect(anchor.querySelector("p")?.className).not.toMatch(/line-clamp-2/);
  });
});
