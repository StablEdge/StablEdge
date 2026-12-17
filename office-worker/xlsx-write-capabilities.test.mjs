import { afterEach, describe, expect, it } from "vitest";
import { listXlsxOpKinds } from "./xlsx-op-registry.mjs";
import { providePathSaveDeps } from "./xlsx-save-path.mjs";
import { WHOLE_OP_KINDS, xlsxWriteCapabilities } from "./xlsx-write.mjs";

describe("xlsxWriteCapabilities（worker xlsx.capabilities）", () => {
  afterEach(() => providePathSaveDeps(null));

  it("没注入按路径保存依赖：path_save=false，只列旧路径认的 5 种", () => {
    const caps = xlsxWriteCapabilities();
    expect(caps.path_save).toBe(false);
    expect(caps.ops).toEqual([
      "xlsx_add_sheet",
      "xlsx_delete_sheet",
      "xlsx_set_cell_formula",
      "xlsx_set_cell_value",
      "xlsx_set_range_values",
    ]);
    expect(caps.ops).toEqual([...WHOLE_OP_KINDS]);
  });

  it("注入后：path_save=true，列注册表里全部 kind（排好序，含表格工具）", () => {
    providePathSaveDeps({});
    const caps = xlsxWriteCapabilities();
    expect(caps.path_save).toBe(true);
    expect(caps.ops).toEqual(listXlsxOpKinds());
    expect(caps.ops).toEqual([...caps.ops].sort());
    for (const kind of ["xlsx_insert_rows", "xlsx_sort_range", "xlsx_replace_text", ...WHOLE_OP_KINDS]) {
      expect(caps.ops).toContain(kind);
    }
  });

  it("返回的 ops 是新数组，改了不影响下次", () => {
    xlsxWriteCapabilities().ops.push("xlsx_bogus");
    expect(xlsxWriteCapabilities().ops).not.toContain("xlsx_bogus");
  });
});
