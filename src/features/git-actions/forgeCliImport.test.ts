import { describe, expect, it } from "vitest";

import { CLI_IMPORT_TEXT, cliImportHintKey } from "./forgeCliImport";

describe("cliImportHintKey", () => {
  it("Windows 用原词条（系统凭据管理器）", () => {
    expect(cliImportHintKey("gh", false)).toBe(CLI_IMPORT_TEXT.gh.hint);
    expect(cliImportHintKey("glab", false)).toBe(CLI_IMPORT_TEXT.glab.hint);
  });

  it("macOS 改用 `*Mac` 词条（钥匙串）", () => {
    expect(cliImportHintKey("gh", true)).toBe("forge.quick.ghImportHintMac");
    expect(cliImportHintKey("glab", true)).toBe("forge.quick.glabImportHintMac");
  });
});
