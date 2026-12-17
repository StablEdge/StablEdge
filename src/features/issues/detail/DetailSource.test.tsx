/** 详情右栏「来源」（界面稿 5）：手动建的写「手动」加燕子，列表里仍不画；外部来源同列表标签。 */
import { beforeAll, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { initI18n } from "../../../i18n";
import { issueRecord } from "../issueTestFixtures";
import { issueRow } from "../list/groupRows";
import { SourceTag } from "../list/SourceTag";
import { DETAIL_TEST_ID } from "./detailConstants";
import { DetailSource } from "./DetailSource";

function sourceRow(): HTMLElement {
  return screen.getByTestId(DETAIL_TEST_ID.source);
}

describe("DetailSource", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("手动建的：详情写「手动」，前面是燕子；列表里不画标签", () => {
    const issue = issueRecord({ source: "manual" });
    render(<DetailSource issue={issue} />);
    expect(sourceRow().textContent).toContain("来源");
    expect(sourceRow().textContent).toContain("手动");
    expect(sourceRow().querySelector("[data-source-icon='swallow']")).not.toBeNull();
    const list = render(<SourceTag row={issueRow(issue)} />);
    expect(list.container.textContent).toBe("");
  });

  it("选中文字建的也归本人，写「本人」", () => {
    render(<DetailSource issue={issueRecord({ source: "selection" })} />);
    expect(sourceRow().textContent).toContain("本人");
    expect(sourceRow().textContent).not.toContain("手动");
  });

  it("GitHub 来的：和列表同一个标签，图标在文字前", () => {
    render(<DetailSource issue={issueRecord({ source: "github" })} />);
    expect(sourceRow().textContent).toContain("GitHub");
    expect(sourceRow().querySelector("[data-source-icon='brand']")).not.toBeNull();
  });

  it("不认识的来源键不画这一行", () => {
    render(<DetailSource issue={issueRecord({ source: "unknown_source" as never })} />);
    expect(screen.queryByTestId(DETAIL_TEST_ID.source)).toBeNull();
  });
});
