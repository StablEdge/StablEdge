import { describe, expect, expectTypeOf, it, vi } from "vitest";

vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn() }));

import type { FocusConfig } from "./focusConfig";
import { focusConfigJson, parseFocusConfig } from "./focusRecords";
import { EMPTY_FOCUS_CONFIG, type FocusConfig as StoreFocusConfig } from "./focusStore";
import { windowCandidate } from "./focusTargets";
import { DEFAULT_TERMINAL_RULES } from "./focusTerminals";

const terminal = windowCandidate({
  hwnd: 11,
  title: "Terminal",
  process_name: "WindowsTerminal.exe",
  pid: 1,
  width: 800,
  height: 600,
  minimized: false,
});

describe("FocusConfig 下沉为叶子模块", () => {
  it("focusStore 仍按原名导出同一个类型", () => {
    expectTypeOf<StoreFocusConfig>().toEqualTypeOf<FocusConfig>();
    expectTypeOf(EMPTY_FOCUS_CONFIG).toEqualTypeOf<FocusConfig>();
  });

  it("focusRecords 写进 config_json 时照旧去掉草稿、补齐默认值，读回来一致", () => {
    const config: FocusConfig = {
      targets: [terminal],
      systemPrompt: "盯着构建",
      draftPrompt: "草稿不入库",
    };
    const json = focusConfigJson(config);
    expect(JSON.parse(json)).not.toHaveProperty("draftPrompt");
    expect(parseFocusConfig(json)).toEqual({
      targets: [terminal],
      systemPrompt: "盯着构建",
      regions: {},
      terminals: [],
      terminalRules: DEFAULT_TERMINAL_RULES,
      files: [],
      remote: undefined,
    });
  });
});
