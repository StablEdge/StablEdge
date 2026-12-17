import { describe, expect, it } from "vitest";
import zhCN from "../../i18n/locales/zh-CN/common.json";
import enUS from "../../i18n/locales/en-US/common.json";
import zhTW from "../../i18n/locales/zh-TW/common.json";
import { TOOL_LABEL_ALIASES, TOOL_LABEL_IDS, TOOL_LABEL_KEY_PREFIX } from "./constants";
import { toolLabel, toolLabelId } from "./toolLabel";

const t = (key: string) => (zhCN as Record<string, string>)[key] ?? key;

describe("tool labels", () => {
  it("has a translation for every id in every maintained locale", () => {
    for (const locale of [zhCN, enUS, zhTW] as Record<string, string>[]) {
      const missing = [...TOOL_LABEL_IDS].filter((id) => !locale[`${TOOL_LABEL_KEY_PREFIX}${id}`]);
      expect(missing).toEqual([]);
    }
  });

  it("points every legacy alias at a known id", () => {
    const dangling = Object.values(TOOL_LABEL_ALIASES).filter((id) => !TOOL_LABEL_IDS.has(id));
    expect(dangling).toEqual([]);
  });

  it("resolves domain names, actions, legacy names and team ids to the same label", () => {
    expect(toolLabel(t, "terminal", "execute")).toBe("执行命令");
    expect(toolLabel(t, "shell_execute")).toBe("执行命令");
    expect(toolLabel(t, "terminal.execute")).toBe("执行命令");
    expect(toolLabel(t, "read")).toBe(toolLabel(t, "text_file.read"));
    expect(toolLabel(t, "browser", "no_such_action")).toBe("浏览器");
    expect(toolLabelId("shell_execute", "kill")).toBe("terminal.execute");
  });

  it("returns nothing for tools it does not know", () => {
    expect(toolLabel(t, "my_plugin_tool")).toBe("");
    expect(toolLabelId("")).toBeNull();
  });
});
