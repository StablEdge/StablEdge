import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  COMPOSER_INPUT_MIN_HEIGHT_CLASS,
  COMPOSER_LINE_HEIGHT,
  COMPOSER_MIN_LINES,
} from "./chatInputClasses";
import { THEME_COMPOSER_MIN_HEIGHT_VAR } from "../../../features/theme/runtime/themeLayoutVars";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("输入框最小高度", () => {
  it("默认两行半 = 行数常量 × 行高常量；用户主题可经变量覆盖（tailwind 字面量与常量一致）", () => {
    expect(COMPOSER_MIN_LINES).toBe(2.5);
    expect(COMPOSER_INPUT_MIN_HEIGHT_CLASS).toBe(
      `min-h-[var(${THEME_COMPOSER_MIN_HEIGHT_VAR},calc(${COMPOSER_MIN_LINES}*${COMPOSER_LINE_HEIGHT}em))]`,
    );
  });

  it("不再有可调的行数变量", () => {
    expect(read("src/index.css")).not.toContain("--composer-min-lines");
  });

  it("普通 / 悬浮输入框（同一个 ChatComposer）与演示输入框都用这个常量", () => {
    for (const path of [
      "src/components/Chat/ChatComposer.tsx",
      "src/features/usage-intro/demo/DemoComposer.tsx",
    ]) {
      const source = read(path);
      expect(source).toContain("COMPOSER_INPUT_MIN_HEIGHT_CLASS");
      expect(source).not.toMatch(/min-h-\[2\.75rem\]/);
    }
  });
});
