import { describe, expect, it } from "vitest";
import { budgetFull, charCount, deriveMemoryTitle, rejectMemory } from "./memoryRules";

describe("deriveMemoryTitle", () => {
  it("matches the host title rules", () => {
    expect(deriveMemoryTitle("\n## **poster-agent** 多画板踩坑\n正文")).toBe(
      "poster-agent 多画板踩坑",
    );
    expect(deriveMemoryTitle("> - [x] 1. `扣图`流程")).toBe("扣图流程");
    expect(deriveMemoryTitle("2、插件错误回传")).toBe("插件错误回传");
    expect(deriveMemoryTitle("生图计价规则。按张计费")).toBe("生图计价规则");
    expect(deriveMemoryTitle("Use v1.2 first. Then retry")).toBe("Use v1.2 first");
    expect(charCount(deriveMemoryTitle("字".repeat(50)))).toBe(30);
    expect(deriveMemoryTitle("###\n- ")).toBe("");
  });
});

describe("rejectMemory", () => {
  const empty = { entries: 0, chars: 0 };

  it("limits deep memory to 200 characters", () => {
    expect(rejectMemory("deep", "字".repeat(200), "", empty)).toBeNull();
    expect(rejectMemory("deep", "字".repeat(201), "", empty)).toBe("deepTooLong");
  });

  it("checks entry count and total characters per scope", () => {
    expect(rejectMemory("deep", "a", "", { entries: 19, chars: 0 })).toBeNull();
    expect(rejectMemory("deep", "a", "", { entries: 20, chars: 0 })).toBe("deepBudget");
    expect(rejectMemory("deep", "a".repeat(100), "", { entries: 1, chars: 1400 })).toBeNull();
    expect(rejectMemory("deep", "a".repeat(101), "", { entries: 1, chars: 1400 })).toBe(
      "deepBudget",
    );
    expect(budgetFull({ entries: 3, chars: 1500 })).toBe(true);
  });

  it("checks experience text and title length", () => {
    expect(rejectMemory("experience", "a".repeat(4001), "t", empty)).toBe("experienceTooLong");
    expect(rejectMemory("experience", "a", "标".repeat(31), empty)).toBe("titleTooLong");
    expect(
      rejectMemory("experience", "a", "标".repeat(30), { entries: 20, chars: 1500 }),
    ).toBeNull();
  });
});
