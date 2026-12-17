import { describe, expect, it } from "vitest";
import type { StorageObject } from "../../api/storageApi";
import { CLOUD_SORT, middleEllipsis, sortCloudEntries } from "./cloudEntryMeta";

const CAPS = {
  can_view: true,
  can_upload: false,
  can_create_folder: false,
  can_update: false,
  can_delete: false,
  can_set_visibility: false,
  read_only: true,
};

function object(name: string, kind: StorageObject["object_kind"], updatedAt: string | null) {
  return {
    uuid: name,
    name,
    object_kind: kind,
    parent_uuid: "root",
    is_dir: kind === "folder",
    size_bytes: 1,
    updated_at: updatedAt,
    visibility: "private",
    capabilities: CAPS,
  } satisfies StorageObject;
}

describe("middleEllipsis", () => {
  it("不超长时原样返回", () => {
    expect(middleEllipsis("合同模板.docx")).toBe("合同模板.docx");
  });

  it("超长时中间省略并保留扩展名，结果不超过宽度预算", () => {
    const name = "2026年第四季度华东区渠道价格与套餐对照表（最终确认版本三）.xlsx";
    const result = middleEllipsis(name, 32);
    expect(result.endsWith("）.xlsx")).toBe(true);
    expect(result.startsWith("2026年第四季度")).toBe(true);
    expect(result).toContain("…");
    const units = Array.from(result).reduce(
      (sum, char) => sum + ((char.codePointAt(0) ?? 0) >= 0x2e80 ? 2 : 1),
      0,
    );
    expect(units).toBeLessThanOrEqual(32);
  });

  it("点后面过长的部分不当扩展名", () => {
    const result = middleEllipsis("release.note-for-the-whole-team-and-partners-2026", 20);
    expect(result).toContain("…");
    expect(result.endsWith("2026")).toBe(true);
  });
});

describe("sortCloudEntries", () => {
  const entries = [
    object("b.txt", "file", "2026-11-01T10:00:00+08:00"),
    object("归档", "folder", "2026-10-01T10:00:00+08:00"),
    object("a.txt", "file", "2026-11-28T10:00:00+08:00"),
    object("c.txt", "file", null),
  ];

  it("默认文件夹在前，文件按修改时间倒序、无时间的排最后", () => {
    const names = sortCloudEntries(entries, { key: CLOUD_SORT.UPDATED, desc: true }).map(
      (entry) => entry.name,
    );
    expect(names).toEqual(["归档", "a.txt", "b.txt", "c.txt"]);
  });

  it("按名称升序时文件夹仍在前", () => {
    const names = sortCloudEntries(entries, { key: CLOUD_SORT.NAME, desc: false }).map(
      (entry) => entry.name,
    );
    expect(names).toEqual(["归档", "a.txt", "b.txt", "c.txt"]);
  });
});
