import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { ToolPermissionCard } from "./ToolPermissionCard";
import { parseSessionOrigin, safeOriginLink, SESSION_ORIGIN_FIELD } from "./sessionOrigin";

const openExternal = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../../platform/shell", () => ({ openExternal }));

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  vi.clearAllMocks();
});

function renderCard(origin: unknown) {
  return render(
    <ToolPermissionCard
      approvalId="a1"
      toolName="skill_install"
      kind="skill_install"
      toolInput={{ action_name: "安装技能", action: "commit", [SESSION_ORIGIN_FIELD]: origin }}
      status="pending"
      onApprove={vi.fn()}
    />,
  );
}

describe("ToolPermissionCard session origin", () => {
  it("does not tag a free session", () => {
    renderCard(undefined);
    expect(screen.queryByTestId("session-origin-notice")).toBeNull();
    renderCard({ external: false, issue_title: "x" });
    expect(screen.queryByTestId("session-origin-notice")).toBeNull();
  });

  it("does not tag cards of other tools even when the payload says external", () => {
    render(
      <ToolPermissionCard
        approvalId="a2"
        toolName="terminal"
        toolInput={{
          action_name: "运行命令",
          action: "execute",
          command: "ls",
          [SESSION_ORIGIN_FIELD]: { external: true, issue_title: "x" },
        }}
        status="pending"
        onApprove={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("session-origin-notice")).toBeNull();
  });

  it("tags an external session with the host title and opens the link externally", async () => {
    renderCard({
      external: true,
      issue_title: "修登录页报错",
      issue_link: "https://github.com/acme/app/issues/7",
    });
    const notice = screen.getByTestId("session-origin-notice");
    expect(notice).toHaveTextContent("外部任务会话发起");
    await userEvent.click(screen.getByRole("button", { name: "修登录页报错" }));
    expect(openExternal).toHaveBeenCalledWith("https://github.com/acme/app/issues/7");
  });

  it.each(["true", 1, [], { external: "yes" }])(
    "tags a malformed origin %j as external, without title or link (Q359)",
    (bad) => {
      renderCard(bad);
      const notice = screen.getByTestId("session-origin-notice");
      expect(notice).toHaveTextContent("外部任务会话发起");
      expect(notice.querySelector("button")).toBeNull();
    },
  );

  it("does not tag when the field is missing or external is false", () => {
    renderCard(undefined);
    expect(screen.queryByTestId("session-origin-notice")).toBeNull();
    renderCard({ external: false });
    expect(screen.queryByTestId("session-origin-notice")).toBeNull();
  });

  it("tags without a title when the host could not look it up", () => {
    renderCard({ external: true });
    const notice = screen.getByTestId("session-origin-notice");
    expect(notice).toHaveTextContent("外部任务会话发起");
    expect(notice.querySelector("button")).toBeNull();
  });

  it("renders the title as escaped text, never as HTML", () => {
    const title = '<img src=x onerror="alert(1)"><b>粗体</b>';
    renderCard({ external: true, issue_title: title, issue_link: "javascript:alert(1)" });
    const notice = screen.getByTestId("session-origin-notice");
    expect(notice.querySelector("img")).toBeNull();
    expect(notice.querySelector("b")).toBeNull();
    expect(notice).toHaveTextContent(title);
    // 非 http(s) 链接被丢掉：标题按纯文本显示，不可点。
    expect(notice.querySelector("button")).toBeNull();
  });
});

describe("sessionOrigin parsing", () => {
  it("only keeps http and https links", () => {
    expect(safeOriginLink("https://a.example/x")).toBe("https://a.example/x");
    expect(safeOriginLink("http://a.example/")).toBe("http://a.example/");
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "file:///c", "/rel", "", 3]) {
      expect(safeOriginLink(bad)).toBeNull();
    }
  });

  it("treats malformed payloads as external without title or link (Q359 fail closed)", () => {
    const bare = { issueTitle: null, issueLink: null };
    for (const bad of [
      "external",
      "true",
      1,
      0,
      null,
      [],
      [true],
      { external: "true" },
      { external: "yes", issue_title: "x", issue_link: "https://a.example/" },
      { external: 1 },
      {},
    ]) {
      expect(parseSessionOrigin({ [SESSION_ORIGIN_FIELD]: bad })).toEqual(bare);
    }
  });

  it("does not tag when the field is missing or the host says not external", () => {
    expect(parseSessionOrigin({})).toBeNull();
    expect(parseSessionOrigin({ [SESSION_ORIGIN_FIELD]: undefined })).toBeNull();
    expect(parseSessionOrigin({ [SESSION_ORIGIN_FIELD]: { external: false } })).toBeNull();
  });

  it("keeps a well-formed external origin", () => {
    expect(parseSessionOrigin({ [SESSION_ORIGIN_FIELD]: { external: true } })).toEqual({
      issueTitle: null,
      issueLink: null,
    });
  });
});
