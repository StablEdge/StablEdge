import { describe, expect, it } from "vitest";
import { isLegacySharedKbPath, knowledgeBasePathsEqual, withKnowledgeBaseSuffix } from "./dialog";
import { resolveOnboardingKbPath } from "../components/Onboarding/onboardingKbPath";

const LEGACY = "C:\\Users\\demo\\StablEdge\\KnowledgeBase";
const ACCOUNT_DEFAULT = "C:\\data\\tenants\\t\\users\\u\\KnowledgeBase";

describe("知识库路径比较", () => {
  it.each([
    LEGACY,
    `${LEGACY}\\`,
    LEGACY.toUpperCase(),
    LEGACY.toLowerCase(),
    LEGACY.replace(/\\/g, "/"),
    `${LEGACY.replace(/\\/g, "/")}/`,
    `\\\\?\\${LEGACY}`,
    "C:\\Users\\demo\\\\StablEdge\\.\\KnowledgeBase",
  ])("旧共享路径的书写变体 %s 都被识别", (variant) => {
    expect(isLegacySharedKbPath(variant, LEGACY)).toBe(true);
  });

  it.each([ACCOUNT_DEFAULT, "D:\\StablEdge\\KnowledgeBase", `${LEGACY}\\nested`, `${LEGACY}-2`])(
    "其他路径 %s 不被拦",
    (path) => {
      expect(isLegacySharedKbPath(path, LEGACY)).toBe(false);
    },
  );

  it("宿主没给旧路径时不拦", () => {
    expect(isLegacySharedKbPath(LEGACY, "")).toBe(false);
    expect(isLegacySharedKbPath(LEGACY, undefined)).toBe(false);
  });

  it("UNC 与 \\\\?\\UNC\\ 写法视为同一路径", () => {
    expect(knowledgeBasePathsEqual("\\\\?\\UNC\\srv\\share\\kb", "\\\\srv\\share\\kb")).toBe(true);
    expect(knowledgeBasePathsEqual("\\\\srv\\share\\kb", "\\srv\\share\\kb")).toBe(false);
  });

  it("选了主目录时补全结果正好是旧共享路径，必须被拦", () => {
    expect(isLegacySharedKbPath(withKnowledgeBaseSuffix("C:\\Users\\demo"), LEGACY)).toBe(true);
  });
});

describe("向导最终知识库路径", () => {
  it("等于宿主默认值时原样保存，不补 StablEdge/KnowledgeBase", () => {
    expect(resolveOnboardingKbPath(ACCOUNT_DEFAULT, ACCOUNT_DEFAULT)).toBe(ACCOUNT_DEFAULT);
    expect(resolveOnboardingKbPath(`${ACCOUNT_DEFAULT}\\`, ACCOUNT_DEFAULT)).toBe(ACCOUNT_DEFAULT);
  });

  it("用户输入的其他根目录照旧补全", () => {
    expect(resolveOnboardingKbPath("D:\\data", ACCOUNT_DEFAULT)).toBe(
      "D:\\data\\StablEdge\\KnowledgeBase",
    );
    expect(resolveOnboardingKbPath("D:\\data", undefined)).toBe(
      "D:\\data\\StablEdge\\KnowledgeBase",
    );
  });
});
