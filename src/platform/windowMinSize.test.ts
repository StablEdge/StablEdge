import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { APP_BASE_MIN_HEIGHT, APP_BASE_MIN_WIDTH } from "./windowMinSize";

interface TauriWindowConfig {
  label?: string;
  minWidth?: number;
  minHeight?: number;
}

function mainWindowConfig(): TauriWindowConfig {
  const confPath = path.join(process.cwd(), "src-tauri", "tauri.conf.json");
  const conf = JSON.parse(readFileSync(confPath, "utf8")) as {
    app?: { windows?: TauriWindowConfig[] };
  };
  const main = conf.app?.windows?.find((w) => w.label === "main");
  if (!main) throw new Error("tauri.conf.json 中找不到 label 为 main 的窗口配置");
  return main;
}

// 出厂下限（配置）与运行期下限（前端）漂移时，窗口会在启动后被突然拉大，或被拖到
// 比出厂下限更小；两份值只能同增同减。
describe("主窗口最小尺寸", () => {
  it("与 tauri.conf.json 的出厂下限一致", () => {
    const main = mainWindowConfig();
    expect(main.minWidth).toBe(APP_BASE_MIN_WIDTH);
    expect(main.minHeight).toBe(APP_BASE_MIN_HEIGHT);
  });
});
