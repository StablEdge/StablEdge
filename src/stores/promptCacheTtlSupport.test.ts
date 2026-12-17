import { describe, expect, it } from "vitest";
import {
  promptCacheTtlOptions,
  promptCacheTtlOptionsOf,
  supportsPromptCacheTtl,
} from "./promptCacheTtlSupport";

describe("supportsPromptCacheTtl（P-013：只看目录 prompt_cache_ttls）", () => {
  it("目录列了档位就出开关", () => {
    expect(supportsPromptCacheTtl({ promptCacheTtls: ["5m", "1h"] })).toBe(true);
    expect(supportsPromptCacheTtl({ promptCacheTtls: ["5m"] })).toBe(true);
  });

  it("空数组 = 不能选，不出开关", () => {
    expect(supportsPromptCacheTtl({ promptCacheTtls: [] })).toBe(false);
  });

  it("缺模型 / 缺字段（旧服务端）时不出控件，也不按名字猜", () => {
    expect(supportsPromptCacheTtl(null)).toBe(false);
    expect(supportsPromptCacheTtl(undefined)).toBe(false);
    expect(supportsPromptCacheTtl({})).toBe(false);
  });

  it("只有桌面不认的取值时当作不能选", () => {
    expect(supportsPromptCacheTtl({ promptCacheTtls: ["24h"] })).toBe(false);
  });
});

describe("promptCacheTtlOptions", () => {
  it("按界面顺序给出，去掉不认的取值", () => {
    expect(promptCacheTtlOptions({ promptCacheTtls: ["5m", "24h", "1h"] })).toEqual(["1h", "5m"]);
  });

  it("只给目录列出的档位", () => {
    expect(promptCacheTtlOptions({ promptCacheTtls: ["5m"] })).toEqual(["5m"]);
  });
});

describe("promptCacheTtlOptionsOf", () => {
  it("多个模型取并集；全都不能选时为空", () => {
    expect(
      promptCacheTtlOptionsOf([
        { promptCacheTtls: ["5m"] },
        undefined,
        { promptCacheTtls: ["1h"] },
      ]),
    ).toEqual(["1h", "5m"]);
    expect(promptCacheTtlOptionsOf([{ promptCacheTtls: [] }, null, {}])).toEqual([]);
  });
});
