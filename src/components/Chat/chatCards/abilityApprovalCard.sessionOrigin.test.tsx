import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { ToolPermissionCard } from "./ToolPermissionCard";
import { SESSION_ORIGIN_FIELD, SESSION_ORIGIN_TOOL_NAMES } from "./sessionOrigin";

const openExternal = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../../platform/shell", () => ({ openExternal }));

const NOTICE = "session-origin-notice";
const LINK = "https://github.com/acme/app/issues/7";

const CARDS = {
  cli_install: {
    kind: "ability_install",
    subject: "cli",
    preview_token: "tok-1",
    items: [
      {
        name: "tsc",
        command: "npm.cmd",
        args: ["install", "--global", "typescript"],
        env_names: [],
        source: "npm",
        risk: [],
      },
    ],
  },
  mcp_install: {
    kind: "ability_install",
    subject: "mcp",
    preview_token: "tok-2",
    items: [
      { name: "fs", command: "npx", args: ["-y"], env_names: [], source: "config", risk: [] },
    ],
  },
} as const;

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  vi.clearAllMocks();
});

function renderCard(toolName: keyof typeof CARDS, origin: unknown) {
  return render(
    <ToolPermissionCard
      approvalId={`a-${toolName}`}
      toolName={toolName}
      kind="ability_install"
      sessionKey={toolName}
      approvalScope="single_call"
      toolInput={{ ...CARDS[toolName], [SESSION_ORIGIN_FIELD]: origin }}
      status="pending"
      onApprove={vi.fn()}
    />,
  );
}

describe.each(["cli_install", "mcp_install"] as const)("%s 安装审批卡的发起方标注", (toolName) => {
  it("外部任务会话：显示标注、任务标题，链接交给系统浏览器", async () => {
    renderCard(toolName, { external: true, issue_title: "修登录页报错", issue_link: LINK });
    expect(screen.getByTestId("install-approval-card")).toBeTruthy();
    const notice = screen.getByTestId(NOTICE);
    expect(notice).toHaveTextContent("外部任务会话发起");
    expect(notice).toHaveTextContent("修登录页报错");
    await userEvent.click(screen.getByRole("button", { name: "修登录页报错" }));
    expect(openExternal).toHaveBeenCalledWith(LINK);
  });

  it("本人会话（宿主判定 Free，sidecar 不写字段）：不显示", () => {
    renderCard(toolName, undefined);
    expect(screen.getByTestId("install-approval-card")).toBeTruthy();
    expect(screen.queryByTestId(NOTICE)).toBeNull();
    renderCard(toolName, { external: false, issue_title: "x" });
    expect(screen.queryByTestId(NOTICE)).toBeNull();
  });

  it("来源查不清（宿主不可达，fail closed）：显示标注、不带标题", () => {
    renderCard(toolName, { external: true });
    const notice = screen.getByTestId(NOTICE);
    expect(notice).toHaveTextContent("外部任务会话发起");
    expect(notice.querySelector("button")).toBeNull();
  });

  it.each(["true", 1, [], { external: "yes" }])(
    "字段形状不对（%j）：按外部会话标注、不带标题（Q359）",
    (bad) => {
      renderCard(toolName, bad);
      expect(screen.getByTestId("install-approval-card")).toBeTruthy();
      const notice = screen.getByTestId(NOTICE);
      expect(notice).toHaveTextContent("外部任务会话发起");
      expect(notice.querySelector("button")).toBeNull();
    },
  );

  it("标题按纯文本渲染，非 http(s) 链接不可点", () => {
    const title = '<img src=x onerror="alert(1)">';
    renderCard(toolName, { external: true, issue_title: title, issue_link: "javascript:alert(1)" });
    const notice = screen.getByTestId(NOTICE);
    expect(notice.querySelector("img")).toBeNull();
    expect(notice).toHaveTextContent(title);
    expect(notice.querySelector("button")).toBeNull();
  });
});

describe("发起方标注的工具范围", () => {
  it("Skill 安装与 CLI / MCP 安装审批卡都在范围内", () => {
    expect([...SESSION_ORIGIN_TOOL_NAMES].sort()).toEqual([
      "cli_install",
      "mcp_install",
      "skill_install",
    ]);
  });
});
