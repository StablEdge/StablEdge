import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
const picked = { path: "C:/out/chart.csv" as string | null };

vi.mock("../../../platform/dialog", () => ({ pickSaveFilePath: async () => picked.path }));
vi.mock("../../../platform/invoke", () => ({
  invokeCmd: async (cmd: string, args: Record<string, unknown>) => {
    calls.push({ cmd, args });
    return args.destPath ?? null;
  },
}));
vi.mock("../../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope" }));
vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn() } }));

const { downloadChartCsv, downloadChartPng } = await import("./chartExport");
const { CMD } = await import("../../../platform/commands");
const { validateChartSpec } = await import("./validateChartSpec");

const result = validateChartSpec({
  v: 1,
  type: "bar",
  columns: ["k", "n"],
  rows: [["=x", 1]],
  x: "k",
  y: "n",
});
if (!result.ok) throw new Error(result.reason);

describe("图表导出走 platform 层", () => {
  beforeEach(() => {
    calls.length = 0;
    picked.path = "C:/out/chart.csv";
  });

  it("CSV：经 FS_WRITE_TEXT 写出，带公式注入防护", async () => {
    expect(await downloadChartCsv(result.spec)).toBe(true);
    expect(calls).toEqual([
      { cmd: CMD.FS_WRITE_TEXT, args: { path: "C:/out/chart.csv", content: "\ufeffk,n\r\n'=x,1" } },
    ]);
  });

  it("PNG：经 MEDIA_WRITE_IMAGE 写出渲染器给的 base64", async () => {
    picked.path = "C:/out/chart.png";
    expect(await downloadChartPng({ toPngDataUrl: () => "data:image/png;base64,QUJD" })).toBe(true);
    expect(calls[0].cmd).toBe(CMD.MEDIA_WRITE_IMAGE);
    expect(calls[0].args).toMatchObject({
      base64Png: "QUJD",
      destPath: "C:/out/chart.png",
      scopeToken: "scope",
    });
  });

  it("用户取消时不写盘", async () => {
    picked.path = null;
    expect(await downloadChartCsv(result.spec)).toBe(false);
    expect(calls).toEqual([]);
  });
});
