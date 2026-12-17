/**
 * 布局按表共用一次请求（批 4，0.4.5.x 大表只读入口显示对象）：探测、网格、对象层先后取同一张表的布局，
 * worker 只收到一次 layout；失效后才重取，取失败不留在缓存里。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { XlsxSessionOpenResult } from "../../../generated/commands";
import { openXlsxSessionHandle } from "./xlsxSessionHandle";

const client = vi.hoisted(() => ({
  xlsxSessionOpen: vi.fn(),
  xlsxSessionLayout: vi.fn(),
  xlsxSessionClose: vi.fn(async () => undefined),
  xlsxSessionQuery: vi.fn(),
  xlsxSessionReadBlocks: vi.fn(),
}));
vi.mock("./xlsxSessionClient", () => client);

const OPEN = {
  sessionId: "sess-1",
  fileHash: "hash",
  rev: 0,
  sheets: [{ sheetId: "s1", name: "Sheet1", visibility: "visible" }],
  styles: [],
} as unknown as XlsxSessionOpenResult;
const LAYOUT = { sheetId: "s1", rowCount: 50_000, colCount: 2, objects: [] };

beforeEach(() => {
  client.xlsxSessionOpen.mockReset().mockResolvedValue(OPEN);
  client.xlsxSessionLayout.mockReset().mockResolvedValue(LAYOUT);
});

describe("XlsxSessionHandle.layout sharing", () => {
  it("probe, grid and object layer share one worker request per sheet", async () => {
    const handle = await openXlsxSessionHandle("C:/w/big.xlsx", () => undefined);
    const probe = await handle.layout("s1");
    const [grid, objects] = await Promise.all([handle.layout("s1"), handle.layout("s1")]);
    expect(client.xlsxSessionLayout).toHaveBeenCalledTimes(1);
    expect(grid).toBe(probe);
    expect(objects).toBe(probe);
  });

  it("refetches only after invalidation, and does not cache failures", async () => {
    const handle = await openXlsxSessionHandle("C:/w/big.xlsx", () => undefined);
    await handle.layout("s1");
    handle.invalidateLayouts(["s1"]);
    await handle.layout("s1");
    expect(client.xlsxSessionLayout).toHaveBeenCalledTimes(2);

    client.xlsxSessionLayout.mockRejectedValueOnce(new Error("worker busy"));
    handle.invalidateLayouts(["s1"]);
    await expect(handle.layout("s1")).rejects.toThrow("worker busy");
    await handle.layout("s1");
    expect(client.xlsxSessionLayout).toHaveBeenCalledTimes(4);
  });
});
