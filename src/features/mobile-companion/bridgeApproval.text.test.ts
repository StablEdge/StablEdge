import { beforeAll, describe, expect, it } from "vitest";
import { initI18n } from "../../i18n";
import { approvalDetail } from "./bridgeApproval";

// 卡片里的固定词句按桌面当前语言取；这里固定用中文界面。
// 不依赖文案表的卡片在 bridgeApproval.test.ts（那边不初始化文案表）。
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

describe("approvalDetail: cards with fixed wording", () => {
  it("conversation create: cross-project target and title + message", () => {
    const detail = approvalDetail(
      meta(
        "conversation",
        {
          title: "调研",
          message: "请调研 A\n再写报告",
          target_is_global: false,
          target_workspace_name: "Other",
          source_workspace_name: "Here",
          cross_project: true,
        },
        { kind: "conversation_create" },
      ),
    );
    expect(detail).toMatchObject({
      kind: "conversation",
      target: "跨项目：Other",
      detail: "调研\n\n请调研 A\n再写报告",
      risk: { level: "normal", codes: ["cross_project"] },
    });
  });

  it("browser login sharing: on/off and the reason", () => {
    const detail = approvalDetail(
      meta("browser", {
        action: "set_login_sharing",
        action_name: "开启 agent 浏览器登录态共享",
        enabled: true,
        reason: "要登录后台",
      }),
    );
    expect(detail).toMatchObject({ kind: "browser", detail: "开启\n要登录后台" });
  });

  it("skill scripts: skill, path, network and argv", () => {
    const detail = approvalDetail(
      meta("skill", {
        action: "run_script",
        skill_name: "pdf",
        path: "scripts/split.py",
        argv: ["a.pdf"],
        network_hosts: ["api.x.com"],
        network_hosts_source: "declared",
      }),
    );
    expect(detail.kind).toBe("skill_script");
    expect(detail.target).toBe("pdf");
    expect(detail.detail).toBe(
      'Skill：pdf\n脚本：scripts/split.py\n运行时：Python\n超时：60 秒\n网络：任意 https 网站（包括内网、任意端口）+ 本机服务（来自 Skill 声明：api.x.com）\n脚本可以连本机服务，本机上不需要口令的服务（例如代理软件、Redis、Docker）脚本也能连上。\n参数：["a.pdf"]',
    );
  });
});
