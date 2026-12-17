import { describe, expect, it } from "vitest";
import { PACK_NAME_MAX_CHARS } from "../../chat/power-pack/constants";
import { packFileName } from "./packTransferFile";
import { duplicatePackName } from "./packRules";

describe("duplicatePackName", () => {
  it("拼上后缀；超长时截原名，总长不超过上限", () => {
    expect(duplicatePackName("写周报", " 副本")).toBe("写周报 副本");
    const long = "长".repeat(PACK_NAME_MAX_CHARS);
    const name = duplicatePackName(long, " 副本");
    expect(Array.from(name)).toHaveLength(PACK_NAME_MAX_CHARS);
    expect(name.endsWith(" 副本")).toBe(true);
  });
});

describe("packFileName", () => {
  it("去掉文件名非法字符，空名用默认名", () => {
    expect(packFileName('周报/v2:"终"')).toBe("周报_v2__终_.power-pack.json");
    expect(packFileName("  ")).toBe("power-pack.power-pack.json");
  });
});
