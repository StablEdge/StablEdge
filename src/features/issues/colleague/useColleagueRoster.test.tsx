/**
 * 同事组候选（Q175-D6）：没关键词给第一页；有关键词防抖后走后端搜索；旧请求晚到不覆盖新结果；
 * 搜索失败保留第一页并标出失败。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ColleagueFetchResult } from "../../../components/Chat/colleagueMentions";

const loadColleagueRoster = vi.hoisted(() => vi.fn());
vi.mock("../../../components/Chat/colleagueDirectory", () => ({ loadColleagueRoster }));
const fetchColleagueList = vi.hoisted(() =>
  vi.fn<(keyword: string) => Promise<ColleagueFetchResult>>(),
);
vi.mock("../../../components/Chat/colleagueMentions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../components/Chat/colleagueMentions")>()),
  fetchColleagueList,
}));

import { COLLEAGUE_SEARCH_DEBOUNCE_MS } from "./constants";
import { useColleagueRoster } from "./useColleagueRoster";

const brief = (uuid: string, name: string) => ({
  user_uuid: uuid,
  company_user_uuid: `c-${uuid}`,
  username: uuid,
  real_name: name,
});
/** 候选带上真名和用户名，供本地按三种名字过滤（Q-315）。 */
const pick = (uuid: string, name: string) => ({
  userUuid: uuid,
  display: name,
  searchNames: [name, uuid],
});
const FIRST_PAGE = [brief("u-1", "张三")];
const ok = (items: ReturnType<typeof brief>[]): ColleagueFetchResult => ({
  status: "ok",
  items,
  truncated: false,
});

/** 手动放行的请求，用来控制返回顺序。 */
function deferred() {
  let resolve!: (value: ColleagueFetchResult) => void;
  const promise = new Promise<ColleagueFetchResult>((r) => (resolve = r));
  return { promise, resolve };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function passDebounce() {
  await act(async () => {
    vi.advanceTimersByTime(COLLEAGUE_SEARCH_DEBOUNCE_MS);
    await Promise.resolve();
  });
}

describe("useColleagueRoster", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    loadColleagueRoster.mockReset();
    loadColleagueRoster.mockResolvedValue(FIRST_PAGE);
    fetchColleagueList.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("没输入关键词时给第一页，不走搜索", async () => {
    const { result } = renderHook(() => useColleagueRoster(true, ""));
    await flush();
    expect(result.current).toEqual({
      items: [pick("u-1", "张三")],
      remote: false,
      searchFailed: false,
    });
    expect(fetchColleagueList).not.toHaveBeenCalled();
  });

  it("关闭时什么都不请求", async () => {
    const { result } = renderHook(() => useColleagueRoster(false, "王"));
    await passDebounce();
    expect(result.current.items).toEqual([]);
    expect(loadColleagueRoster).not.toHaveBeenCalled();
    expect(fetchColleagueList).not.toHaveBeenCalled();
  });

  it("防抖：连续输入只在停顿后按最后的关键词搜一次", async () => {
    fetchColleagueList.mockResolvedValue(ok([brief("u-99", "王五")]));
    const { result, rerender } = renderHook(({ q }) => useColleagueRoster(true, q), {
      initialProps: { q: "王" },
    });
    await flush();
    rerender({ q: "王五" });
    await act(async () => {
      vi.advanceTimersByTime(COLLEAGUE_SEARCH_DEBOUNCE_MS - 1);
    });
    expect(fetchColleagueList).not.toHaveBeenCalled();
    await passDebounce();
    await flush();
    expect(fetchColleagueList).toHaveBeenCalledTimes(1);
    expect(fetchColleagueList).toHaveBeenCalledWith("王五");
    expect(result.current).toEqual({
      items: [pick("u-99", "王五")],
      remote: true,
      searchFailed: false,
    });
  });

  it("竞态：先发的请求晚返回，不覆盖后发请求的结果", async () => {
    const slow = deferred();
    const fast = deferred();
    fetchColleagueList.mockImplementation((keyword) =>
      keyword === "王" ? slow.promise : fast.promise,
    );
    const { result, rerender } = renderHook(({ q }) => useColleagueRoster(true, q), {
      initialProps: { q: "王" },
    });
    await passDebounce();
    rerender({ q: "王五" });
    await passDebounce();
    expect(fetchColleagueList).toHaveBeenCalledTimes(2);
    await act(async () => {
      fast.resolve(ok([brief("u-99", "王五")]));
      await Promise.resolve();
    });
    await act(async () => {
      slow.resolve(ok([brief("u-50", "王二")]));
      await Promise.resolve();
    });
    expect(result.current.items).toEqual([pick("u-99", "王五")]);
  });

  it("搜索失败：保留第一页并标出失败，清空关键词后失败标记消失", async () => {
    fetchColleagueList.mockResolvedValue({ status: "failed" });
    const { result, rerender } = renderHook(({ q }) => useColleagueRoster(true, q), {
      initialProps: { q: "王五" },
    });
    await passDebounce();
    await flush();
    expect(result.current).toEqual({
      items: [pick("u-1", "张三")],
      remote: false,
      searchFailed: true,
    });
    rerender({ q: "" });
    expect(result.current.searchFailed).toBe(false);
  });
});
