import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSegment } from "../../stores/renderTurnsSegments";
import { CMD } from "../../platform/commands";
import { findPages, mergeFindHits } from "./findPages";
import { SEARCHABLE_SEG_TYPES } from "../workspace-search/constants";

const host = vi.hoisted(() => ({ invoke: vi.fn(), generation: 1 }));
vi.mock("../../platform/invoke", () => ({ invokeCmd: host.invoke }));
vi.mock("../../platform/accountScope", () => ({
  isCurrentAccountScopeGeneration: (generation: number) => host.generation === generation,
}));

function page(rows: unknown[], nextOrd: number | null = null, revision = 7) {
  return {
    rowsJson: JSON.stringify(rows),
    searchableTypes: SEARCHABLE_SEG_TYPES,
    nextOrd,
    revision,
    legacy: false,
  };
}
const run = () => findPages("t", 1, "needle", () => true);
const first = createSegment("t", "u", 1, "user", "user", "Needle");
const last = createSegment("t", "a", 2, "assistant", "assistant_final", "**Needle** needle");

beforeEach(() => {
  host.generation = 1;
  host.invoke.mockReset();
});

describe("只读分页查找", () => {
  it("跨过空投影页，按可见文字计数并让实时删除覆盖旧命中", async () => {
    host.invoke.mockResolvedValueOnce(page([], 5)).mockResolvedValueOnce(page([last, first]));
    const hits = (await run())!;
    expect(host.invoke.mock.calls).toEqual([
      [CMD.THREAD_FIND_PAGE, { threadId: "t", afterOrd: null }],
      [CMD.THREAD_FIND_PAGE, { threadId: "t", afterOrd: 5 }],
    ]);
    expect(mergeFindHits(hits, [], "needle").map((m) => [m.segmentId, m.ordinal])).toEqual([
      [first.id, 0],
      [last.id, 0],
      [last.id, 1],
    ]);
    expect(mergeFindHits(hits, [{ ...last, content: "" }], "needle")).toMatchObject([
      { segmentId: first.id, revision: 7 },
    ]);
  });

  it("只用首批的类型表，跨页命中并合入未落盘的实况", async () => {
    host.invoke
      .mockResolvedValueOnce(page([first], 0))
      .mockResolvedValueOnce({ ...page([last]), searchableTypes: [] });
    const hits = (await run())!;
    const live = createSegment("t", "now", 3, "user", "user", "needle");
    expect(mergeFindHits(hits, [live], "needle").map((hit) => hit.segmentId)).toEqual([
      first.id,
      last.id,
      last.id,
      live.id,
    ]);
  });

  it("切走对话后丢掉在途页，不继续取下一页", async () => {
    let active = true;
    host.invoke.mockImplementationOnce(async () => {
      active = false;
      return page([first], 0);
    });
    await expect(findPages("t", 1, "needle", () => active)).resolves.toBeNull();
    expect(host.invoke).toHaveBeenCalledTimes(1);
  });

  it("版本变化只重试一次，不拼接两个快照", async () => {
    host.invoke
      .mockResolvedValueOnce(page([first], 1))
      .mockResolvedValueOnce(page([last], null, 8))
      .mockResolvedValueOnce(page([last], null, 8));
    const hits = await run();
    expect(hits?.map(({ match }) => match.segmentId)).toEqual([last.id, last.id]);
    expect(host.invoke.mock.calls[2][1].afterOrd).toBeNull();
    for (let i = 0; i < 2; i++) {
      host.invoke.mockResolvedValueOnce(page([], 1)).mockResolvedValueOnce(page([], null, 9));
    }
    await expect(run()).rejects.toThrow("THREAD_FIND_REVISION_CHANGED");
  });

  it("游标不前进显式失败；换号与取消不再读后续页", async () => {
    host.invoke.mockResolvedValueOnce(page([], 3)).mockResolvedValueOnce(page([], 3));
    await expect(run()).rejects.toThrow("THREAD_FIND_PAGE_INVALID");
    host.invoke.mockImplementationOnce(async () => {
      host.generation++;
      return page([], 5);
    });
    await expect(run()).resolves.toBeNull();
    await expect(findPages("t", 2, "x", () => false)).resolves.toBeNull();
    expect(host.invoke).toHaveBeenCalledTimes(3);
  });
});
