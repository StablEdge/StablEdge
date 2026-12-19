import { describe, expect, it } from "vitest";
import {
  cleanToolErrorText,
  displayToolOutput,
  isFailedToolOutput,
  structuredErrorMessage,
} from "./toolOutputDisplay";

const t = (key: string, options?: Record<string, unknown>) =>
  options ? `${key}${JSON.stringify(options)}` : key;

const MEMORY_ENTRY = JSON.stringify({
  id: "mem-1",
  workspace_uuid: "ws",
  title: "记忆读写删测试",
  text: "正文",
  created_at: 1,
});

describe("isFailedToolOutput", () => {
  it.each([
    "Error running memory: 参数无效：缺少参数 append.note。",
    "Error: call_deferred_tool 需要 name",
    "[error] gh 未登录",
    "fetch_page 失败：超时",
    '{"error": {"code": "not_running", "message": "子代理已结束"}}',
    '{"error": "boom"}',
    '{"ok": false, "member": "m1", "note": "对方没回"}',
    "Memory entry not found.",
  ])("认出失败：%s", (output) => {
    expect(isFailedToolOutput(output)).toBe(true);
  });

  it.each([
    undefined,
    "",
    '{"ok": true, "action": "reply", "worker_id": "w", "outcome": "answered"}',
    `Memory saved to project scope. ${MEMORY_ENTRY}`,
    "[exit_code: 0]",
    "普通文本里提到 Error 不算",
  ])("成功或进行中不算失败：%s", (output) => {
    expect(isFailedToolOutput(output)).toBe(false);
  });
});

describe("structuredErrorMessage", () => {
  it("优先取 message，退回 code", () => {
    expect(structuredErrorMessage('{"error":{"code":"x","message":"说明"}}')).toBe("说明");
    expect(structuredErrorMessage('{"error":{"code":"x"}}')).toBe("x");
  });

  it("不是结构化错误返回 null", () => {
    expect(structuredErrorMessage('{"ok":true}')).toBeNull();
    expect(structuredErrorMessage("纯文本")).toBeNull();
    expect(structuredErrorMessage("[1,2]")).toBeNull();
  });
});

describe("cleanToolErrorText", () => {
  it("去掉 Error running 前缀与给模型的纠偏话术", () => {
    expect(
      cleanToolErrorText(
        "Error running memory: 参数无效：缺少参数 append.note；不支持参数 append.text。请按工具参数定义改正后再调用；原样重试会得到同样的错误。",
      ),
    ).toBe("参数无效：缺少参数 append.note；不支持参数 append.text。");
  });
});

describe("displayToolOutput", () => {
  it("子代理回执等结构化成功结果不显示正文", () => {
    const output = '{"ok": true, "action": "reply", "worker_id": "toolu_1", "outcome": "answered"}';
    expect(displayToolOutput("subagent_tool", "{}", output, t)).toBe("");
  });

  it("结构化错误只显示说明", () => {
    expect(
      displayToolOutput("plugin_workspace", "{}", '{"error":{"code":"c","message":"未绑定"}}', t),
    ).toBe("未绑定");
    expect(displayToolOutput("plugin_workspace", "{}", '{"error":{}}', t)).toBe(
      "tool.output.failed",
    );
  });

  it("memory append 成功显示一句摘要，不显示条目 JSON", () => {
    const input = JSON.stringify({ action: "append", title: "记忆读写删测试", text: "正文" });
    const shown = displayToolOutput(
      "memory",
      input,
      `Memory saved to project scope. ${MEMORY_ENTRY}`,
      t,
    );
    expect(shown).toBe('tool.output.memorySavedNamed{"name":"记忆读写删测试"}');
    expect(shown).not.toContain("workspace_uuid");
  });

  it("memory update / forget / 未找到", () => {
    const update = JSON.stringify({ action: "update", memory_id: "mem-1" });
    expect(displayToolOutput("memory", update, MEMORY_ENTRY, t)).toBe(
      'tool.output.memoryUpdatedNamed{"name":"记忆读写删测试"}',
    );
    expect(displayToolOutput("memory", "{}", "Memory forgotten.", t)).toBe(
      "tool.output.memoryForgotten",
    );
    expect(displayToolOutput("memory", "{}", "Memory entry not found.", t)).toBe(
      "tool.output.memoryNotFound",
    );
  });

  it("tool_search 只列工具名", () => {
    const output = JSON.stringify([
      { name: "office", description: "d", parameters: { type: "object" } },
      { name: "cicd", description: "d", parameters: {} },
    ]);
    expect(displayToolOutput("tool_search", "{}", output, t)).toBe(
      'tool.output.toolsFound{"count":2,"names":"office, cicd"}',
    );
  });

  it("参数错误去掉模型话术", () => {
    expect(
      displayToolOutput(
        "memory",
        "{}",
        "Error running memory: 参数无效：缺少参数 append.note。请按工具参数定义改正后再调用；原样重试会得到同样的错误。",
        t,
      ),
    ).toBe("参数无效：缺少参数 append.note。");
  });

  it("外部任务会话的浏览器拒绝按 code 换成界面文案", () => {
    const refused =
      'Error running browser: {"error": {"code": "VALIDATION_FAILED", "message": "[LOGIN_EXTERNAL_NO_ISOLATED_BROWSER] 外部任务会话不能使用你的登录态；请不要重试"}}';
    expect(isFailedToolOutput(refused)).toBe(true);
    expect(displayToolOutput("browser", "{}", refused, t)).toBe(
      "tool.output.browserExternalNoIsolated",
    );
    expect(
      displayToolOutput("browser", "{}", "Error: [LOGIN_EXTERNAL_SESSION_RESET] 请重新打开", t),
    ).toBe("tool.output.browserExternalSessionReset");
    const mention = "mentions LOGIN_EXTERNAL_SESSION_RESET without tag";
    expect(displayToolOutput("browser", "{}", mention, t)).toBe(mention);
  });

  it("Linux 上没装或装了太旧的 Google Chrome 按 code 换成界面文案", () => {
    const missing =
      'Error running browser: {"error": {"code": "VALIDATION_FAILED", "message": "[AGENT_BROWSER_CHROME_NOT_INSTALLED] 这台电脑上没有找到 Google Chrome；请不要原样重试"}}';
    expect(isFailedToolOutput(missing)).toBe(true);
    expect(displayToolOutput("browser", "{}", missing, t)).toBe(
      "tool.output.browserChromeNotInstalled",
    );
    expect(
      displayToolOutput("browser", "{}", "Error: [AGENT_BROWSER_CHROME_TOO_OLD] 版本太旧", t),
    ).toBe("tool.output.browserChromeTooOld");
    expect(
      displayToolOutput(
        "browser",
        "{}",
        "Error: [AGENT_BROWSER_CHROME_PACKAGING_UNSUPPORTED] snap 版",
        t,
      ),
    ).toBe("tool.output.browserChromePackagingUnsupported");
  });

  it("Edge 更新挂起导致启动失败时按 code 换成界面文案", () => {
    const failed =
      "Error running browser: Sandbox execution failed: [EDGE_UPDATE_PENDING] Microsoft Edge 有一个未完成的更新";
    expect(isFailedToolOutput(failed)).toBe(true);
    expect(displayToolOutput("browser", "{}", failed, t)).toBe(
      "tool.output.browserEdgeUpdatePending",
    );
    const mention = "mentions EDGE_UPDATE_PENDING without tag";
    expect(displayToolOutput("browser", "{}", mention, t)).toBe(mention);
  });

  it("browser_open 的真实回执带失败前缀，判为失败，已登记码换成界面文案", () => {
    const receipt =
      "Error: 打开失败: Sandbox execution failed: [EDGE_UPDATE_PENDING] Microsoft Edge 有一个未完成的更新（当前 157.0.4341.60 → 新版 158.0.4370.33），导致无法启动。…";
    expect(isFailedToolOutput(receipt)).toBe(true);
    expect(displayToolOutput("browser", "{}", receipt, t)).toBe(
      "tool.output.browserEdgeUpdatePending",
    );
  });

  it("正常输出只提到 EDGE_UPDATE_PENDING 这个词、没有方括号标签时原样显示", () => {
    const normal = "已打开: https://example.com（日志里提到 EDGE_UPDATE_PENDING）";
    expect(displayToolOutput("browser", "{}", normal, t)).toBe(normal);
  });

  it("纯文本结果原样保留", () => {
    expect(displayToolOutput("pdf_read", "{}", "第一页正文", t)).toBe("第一页正文");
    expect(displayToolOutput("cicd", "{}", "[error] gh 未登录", t)).toBe("[error] gh 未登录");
  });
});
