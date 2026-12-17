import { beforeAll, describe, expect, it } from "vitest";
import { initI18n } from "../../i18n";
import { approvalDetail } from "./bridgeApproval";

// 卡片里的固定词句按桌面当前语言取；这里固定用中文界面。
beforeAll(async () => {
  await initI18n("zh-CN");
});

const meta = (toolName: string, toolInput: Record<string, unknown>, extra = {}) => ({
  approvalId: "ap1",
  status: "pending",
  toolName,
  toolInput,
  ...extra,
});

describe("approvalDetail: installs", () => {
  const item = (name: string, risk: string[] = []) => ({
    name,
    command: "npx",
    args: ["-y", `@scope/${name}`, "--dir", "a b"],
    env_names: ["API_KEY"],
    source: "config",
    risk,
  });

  it("lists MCP/CLI install items with their risks and external origin", () => {
    const detail = approvalDetail(
      meta(
        "mcp_install",
        {
          action_name: "安装 MCP",
          subject: "mcp",
          preview_token: "tok",
          items: [item("fs", ["launcher_not_allowlisted"]), item("git")],
          session_origin: { external: true, issue_title: "外部工单 #12" },
        },
        { kind: "ability_install" },
      ),
    );
    expect(detail).toEqual({
      kind: "ability_install",
      action: "安装 MCP",
      target: "mcp: fs, git",
      items: [
        {
          name: "fs",
          cmd: 'npx -y @scope/fs --dir "a b"',
          env: ["API_KEY"],
          risk: ["launcher_not_allowlisted"],
        },
        { name: "git", cmd: 'npx -y @scope/git --dir "a b"', env: ["API_KEY"] },
      ],
      risk: { level: "high", codes: ["launcher_not_allowlisted"] },
      origin: { external_issue: "外部工单 #12" },
      scope: "single_call",
      allow: true,
    });
  });

  it("keeps at most five items and flags the cut", () => {
    const items = Array.from({ length: 7 }, (_, i) =>
      item(`s${i}`, i === 6 ? ["relative_command"] : []),
    );
    const detail = approvalDetail(
      meta(
        "cli_install",
        { subject: "cli", preview_token: "t", items },
        { kind: "ability_install" },
      ),
    );
    expect(detail.items).toHaveLength(5);
    expect(detail.truncated).toBe(true);
    // 没带上的条目的风险也要算进总风险。
    expect(detail.risk?.codes).toEqual(["relative_command"]);
  });

  it("only allows rejecting an invalid install payload", () => {
    const detail = approvalDetail(
      meta("mcp_install", { subject: "mcp", items: [{ name: "x" }] }, { kind: "ability_install" }),
    );
    expect(detail.allow).toBe(false);
    expect(detail.kind).toBe("ability_install");
    expect(detail.items).toBeUndefined();
    expect(JSON.parse(detail.detail ?? "")).toEqual({ subject: "mcp", items: [{ name: "x" }] });
  });

  it("summarizes a skill install candidate and its host risks", () => {
    const detail = approvalDetail(
      meta(
        "skill_install",
        {
          action_name: "安装 Skill",
          source: "github.com/acme/skills",
          source_trust: "third_party",
          risks: [{ code: "network_script", level: "warning", message: "会联网" }],
          candidate: {
            id: "c1",
            name: "pdf-tools",
            file_count: 3,
            risks: [{ code: "exec_binary", level: "high", message: "包含可执行文件" }],
          },
        },
        { kind: "skill_install" },
      ),
    );
    expect(detail).toEqual({
      kind: "skill_install",
      action: "安装 Skill",
      target: "skill: pdf-tools",
      items: [
        { name: "pdf-tools", cmd: "github.com/acme/skills（3 个文件）", risk: ["exec_binary"] },
      ],
      risk: {
        level: "high",
        codes: ["source_trust:third_party", "network_script", "exec_binary"],
        reason: "包含可执行文件",
      },
      scope: "standard",
      allow: true,
    });
  });

  it("only allows rejecting a skill install without preview details", () => {
    const detail = approvalDetail(
      meta("skill_install", { action: "commit", preview: "Preview details are unavailable" }),
    );
    expect(detail.allow).toBe(false);
    expect(detail.detail).toContain("Preview details are unavailable");
  });
});

describe("approvalDetail: MCP calls", () => {
  it("MCP calls: server/tool, annotations as risk, params as detail", () => {
    const detail = approvalDetail(
      meta(
        "mcp__fs__delete",
        { path: "/tmp/x" },
        {
          kind: "mcp_tool",
          mcp: {
            server: "fs",
            tool: "delete",
            title: "删除文件",
            annotations: { destructive: true },
          },
        },
      ),
    );
    expect(detail).toEqual({
      kind: "mcp",
      action: "删除文件",
      target: "fs/delete",
      detail: '{"path":"/tmp/x"}',
      risk: { level: "high", codes: ["destructive", "self_reported"] },
      scope: "standard",
      allow: true,
    });
  });
});
