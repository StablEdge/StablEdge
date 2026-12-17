import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const openExternal = vi.hoisted(() => vi.fn(async () => undefined));
const openMessagePanelAt = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/shell", () => ({ openExternal }));
vi.mock("../../messages/panel-focus/messagePanelFocusStore", () => ({
  openMessagePanelAt,
}));

import { intakeItem } from "../intake/intakeTestFixtures";
import { issueRecord } from "../issueTestFixtures";
import { declinedBackIssue } from "../pending/pendingItemTestFixtures";
import { intakeRow, issueRow, type IssueListRow } from "./groupRows";
import { RowSourceTags, SourceTag } from "./SourceTag";
import { sourceLinkTarget } from "./sourceLinkTarget";

/** 红色标签（`ToneTag` 的 danger 档）。 */
const DANGER_TAG = '[data-tone="danger"]';

/** 标签画在列表行的按钮里：点标签不能连带打开详情。 */
function inRow(row: IssueListRow, onRow: () => void) {
  return render(
    <button type="button" onClick={onRow} data-testid="row">
      <RowSourceTags row={row} />
    </button>,
  );
}

function withLink(link: string | null): IssueListRow {
  return { ...issueRow(issueRecord({ source: "github" })), sourceLink: link };
}

describe("SourceTag", () => {
  beforeEach(() => {
    openExternal.mockClear();
    openMessagePanelAt.mockClear();
  });

  it("链接判定：https 走浏览器、同事会话回消息中心，其余不可点", () => {
    expect(sourceLinkTarget("https://github.com/a/b/issues/1")).toBe("web");
    expect(sourceLinkTarget("colleague:share-1")).toBe("message");
    expect(sourceLinkTarget("feishu:chat/1")).toBeNull();
    expect(sourceLinkTarget(null)).toBeNull();
  });

  it("本人发起的任务不画来源标签", () => {
    const { container } = render(<SourceTag row={issueRow(issueRecord({ source: "manual" }))} />);
    expect(container.textContent).toBe("");
  });

  it("有网页链接时点标签用系统浏览器打开，不打开详情", () => {
    const onRow = vi.fn();
    inRow(withLink("https://github.com/acme/app/issues/12"), onRow);
    fireEvent.click(screen.getByTestId("source-tag-link"));
    expect(openExternal).toHaveBeenCalledWith("https://github.com/acme/app/issues/12");
    expect(onRow).not.toHaveBeenCalled();
  });

  it("同事转发的会话回到消息中心那一行；键盘 Enter 等同点击", () => {
    inRow(withLink("colleague:share-9"), vi.fn());
    fireEvent.keyDown(screen.getByTestId("source-tag-link"), { key: "Enter" });
    expect(openMessagePanelAt).toHaveBeenCalledWith({ conversationId: "colleague:share-9" });
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("没有可回去的链接时只显示标签，点了照常打开详情", () => {
    const onRow = vi.fn();
    inRow(withLink("feishu:chat/1"), onRow);
    expect(screen.queryByTestId("source-tag-link")).toBeNull();
    expect(screen.getByTestId("row").textContent).toMatch(/issues\.list\.source\.github|GitHub/);
    fireEvent.click(screen.getByTestId("row"));
    expect(onRow).toHaveBeenCalledTimes(1);
  });

  it("待接入带发起人与研判建议 / 处理状态", () => {
    inRow(intakeRow(intakeItem({ actorDisplay: "赵磊" })), vi.fn());
    const text = screen.getByTestId("row").textContent ?? "";
    expect(text).toContain("赵磊");
    expect(text).toMatch(/issues\.intake\.suggestion\.accept|建议/);
  });

  it("被拒绝退回的任务标红色「被拒绝」并带出拒绝的同事；普通任务行没有这个标签", () => {
    const declined = inRow(issueRow(declinedBackIssue()), vi.fn());
    const tag = declined.container.querySelector(DANGER_TAG);
    expect(tag?.textContent).toMatch(/issues\.list\.source\.declinedBack|被拒绝/);
    expect(tag?.textContent).toContain("Alice");
    const plain = inRow(issueRow(issueRecord({ source: "github" })), vi.fn());
    expect(plain.container.querySelector(DANGER_TAG)).toBeNull();
  });
});
