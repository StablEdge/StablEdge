/**
 * 被拒绝退回的任务行在列表里画出来的两处文字（用户 11-19 定，按稿）：状态列图标的说明写「待处理」，
 * 标题旁的一句提示写「拒绝原因：」加对方写的原因；对方没写原因仍是「回到你手上」那句。
 * 顺序和纯逻辑见 `waitOrder.test.ts`。
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";

const invokeCmd = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenHostEvent: vi.fn(async () => () => undefined),
}));

import type { IssueRecord } from "../../../generated/commands";
import { initI18n } from "../../../i18n";
import { declinedBackIssue } from "../pending/pendingItemTestFixtures";
import { issueRow } from "./groupRows";
import { IssueListRowItem } from "./IssueListRowItem";

const REASON = "排期已满，本周无法处理";
const HINT = "[data-col='hint']";
/** 状态列图标的说明（title）：现在写的、原来写的。 */
const STATUS_TITLE = '[title="待处理"]';
const OLD_STATUS_TITLE = '[title="已拒绝"]';

function withReason(reason: string | null): IssueRecord {
  const issue = declinedBackIssue();
  return { ...issue, colleague: issue.colleague && { ...issue.colleague, reason } };
}

function renderRow(issue: IssueRecord): HTMLElement {
  const { container } = render(
    <ul>
      <IssueListRowItem row={issueRow(issue)} active={false} now={0} onOpen={vi.fn()} />
    </ul>,
  );
  return container;
}

describe("被拒绝退回的任务行：列表里画出来的文字", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("状态列图标的说明写「待处理」，不再写「已拒绝」", () => {
    const container = renderRow(withReason(REASON));
    expect(container.querySelector(STATUS_TITLE)).not.toBeNull();
    expect(container.querySelector(OLD_STATUS_TITLE)).toBeNull();
  });

  it("对方写了原因：提示写「拒绝原因：」加原文", () => {
    const hint = renderRow(withReason(REASON)).querySelector(HINT);
    expect(hint?.textContent).toBe(`拒绝原因：${REASON}`);
    expect(hint?.getAttribute("title")).toBe(`拒绝原因：${REASON}`);
  });

  it("对方没写原因：仍是「回到你手上」那句，不带前缀", () => {
    for (const reason of [null, "  "]) {
      const hint = renderRow(withReason(reason)).querySelector(HINT);
      expect(hint?.textContent).toContain("回到你手上");
      expect(hint?.textContent).not.toContain("拒绝原因");
    }
  });
});
