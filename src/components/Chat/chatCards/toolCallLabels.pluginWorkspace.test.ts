import { describe, expect, it } from "vitest";
import enUS from "../../../i18n/locales/en-US/chat.json";
import zhCN from "../../../i18n/locales/zh-CN/chat.json";
import { getPluginToolLabel } from "./toolCallLabels";

const PLUGIN_WORKSPACE_TOOL = "plugin_workspace";
const WORKER_ERRORS_KEY = "tool.pluginWorkspace.workerErrors";
const FALLBACK_KEY = "tool.pluginWorkspace.fallback";

const echoKey = (key: string): string => key;

describe("plugin_workspace worker_errors label", () => {
  it("maps the read-only worker_errors action to its own label", () => {
    const input = JSON.stringify({ action: "worker_errors", limit: 5 });
    expect(getPluginToolLabel(PLUGIN_WORKSPACE_TOOL, input, echoKey)).toBe(WORKER_ERRORS_KEY);
  });

  it("keeps unknown actions on the fallback label", () => {
    const input = JSON.stringify({ action: "not_a_real_action" });
    expect(getPluginToolLabel(PLUGIN_WORKSPACE_TOOL, input, echoKey)).toBe(FALLBACK_KEY);
  });

  it("has zh-CN and en-US text for the label", () => {
    const zh: Record<string, unknown> = zhCN;
    const en: Record<string, unknown> = enUS;
    expect(zh[WORKER_ERRORS_KEY]).toBeTruthy();
    expect(en[WORKER_ERRORS_KEY]).toBeTruthy();
  });
});
