/** 文档编辑保护：解析口径（enforcedProtection）与 inspect 输出的 protection 字段。 */
import { describe, expect, it } from "vitest";
import { inspectDocx } from "./docx.mjs";
import { enforcedProtection } from "./docx-protection.mjs";
import { buildDocx } from "./test-fixtures.mjs";

const SETTINGS_PART = "word/settings.xml";
const BODY = "<w:p><w:r><w:t>a</w:t></w:r></w:p>";

const settings = (protectionAttrs) =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:documentProtection ${protectionAttrs}/></w:settings>`;

async function inspectWith(settingsXml) {
  const parts = settingsXml ? { [SETTINGS_PART]: settingsXml } : {};
  return inspectDocx({ docx_base64: await buildDocx(BODY, "", parts) });
}

describe("enforcedProtection", () => {
  it.each(["readOnly", "comments", "trackedChanges", "forms"])("returns w:edit=%s when enforced", (edit) => {
    expect(enforcedProtection(settings(`w:edit="${edit}" w:enforcement="1"`))).toBe(edit);
  });

  it("accepts true / on as enforced", () => {
    expect(enforcedProtection(settings('w:edit="readOnly" w:enforcement="true"'))).toBe("readOnly");
    expect(enforcedProtection(settings('w:edit="readOnly" w:enforcement="on"'))).toBe("readOnly");
  });

  it("ignores protection that is not enforced, edit=none or missing", () => {
    expect(enforcedProtection(settings('w:edit="readOnly" w:enforcement="0"'))).toBeNull();
    expect(enforcedProtection(settings('w:edit="readOnly"'))).toBeNull();
    expect(enforcedProtection(settings('w:edit="none" w:enforcement="1"'))).toBeNull();
    expect(enforcedProtection(settings('w:enforcement="1"'))).toBeNull();
    expect(enforcedProtection("")).toBeNull();
  });
});

describe("inspect protection", () => {
  it("reports the enforced protection type", async () => {
    const model = await inspectWith(settings('w:edit="comments" w:enforcement="1"'));
    expect(model.protection).toEqual({ edit: "comments" });
  });

  it("omits protection when the document is not protected", async () => {
    expect(await inspectWith(null)).not.toHaveProperty("protection");
    const off = await inspectWith(settings('w:edit="readOnly" w:enforcement="0"'));
    expect(off).not.toHaveProperty("protection");
  });
});
