/**
 * 负责人弹出层「同事」组的候选（Q175-D6），复用 `/colleagues` 数据层，不新增 IPC：
 * - 没输入关键词：目录第一页（`loadColleagueRoster`，模块内缓存，最多 `COLLEAGUES_LIMIT` 人）；
 * - 输入了关键词：防抖 `COLLEAGUE_SEARCH_DEBOUNCE_MS` 后 `fetchColleagueList(keyword)` 走后端搜索，
 *   第一页之外的同事也能搜到、选中。结果标成 `remote`，弹出层不再按显示名二次过滤；
 * - 竞态：每次请求带序号，只认最新那次的结果，先发后到的旧响应直接丢掉；
 * - 搜索失败：保留第一页（弹出层照常本地过滤）并给 `searchFailed`，由调用方出提示，不白屏。
 *
 * 不用 `loadColleagueDirectory`：它把失败吞成空列表，分不出「没搜到」与「搜索失败」。
 * 只在同事开关打开、且弹出层要显示同事组时才请求。
 */
import { useEffect, useRef, useState } from "react";
import { loadColleagueRoster } from "../../../components/Chat/colleagueDirectory";
import {
  colleagueDisplayName,
  colleagueSearchNames,
  fetchColleagueList,
  type ColleagueBrief,
} from "../../../components/Chat/colleagueMentions";
import type { ColleaguePick } from "../assigneeValue";
import { COLLEAGUE_SEARCH_DEBOUNCE_MS } from "./constants";

export interface ColleagueRoster {
  /** 当前要给出的同事（未搜索 / 搜索中 / 搜索失败时是第一页，搜到后是搜索结果）。 */
  items: readonly ColleaguePick[];
  /** `items` 是后端按关键词搜出来的：弹出层不再按显示名过滤。 */
  remote: boolean;
  /** 最近一次关键词搜索失败（`items` 退回第一页）。 */
  searchFailed: boolean;
}

const EMPTY_ITEMS: readonly ColleaguePick[] = [];
const EMPTY: ColleagueRoster = { items: EMPTY_ITEMS, remote: false, searchFailed: false };

interface SearchState {
  keyword: string;
  items: readonly ColleaguePick[] | null;
  failed: boolean;
}

function toPicks(items: readonly ColleagueBrief[]): ColleaguePick[] {
  return items
    .filter((item) => item.user_uuid)
    .map((item) => ({
      userUuid: item.user_uuid,
      display: colleagueDisplayName(item),
      searchNames: colleagueSearchNames(item),
    }));
}

export function useColleagueRoster(enabled: boolean, query = ""): ColleagueRoster {
  const [firstPage, setFirstPage] = useState<readonly ColleaguePick[]>(EMPTY_ITEMS);
  const [search, setSearch] = useState<SearchState | null>(null);
  const latest = useRef(0);
  const keyword = query.trim();

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void loadColleagueRoster().then((items) => {
      if (live) setFirstPage(toPicks(items));
    });
    return () => {
      live = false;
    };
  }, [enabled]);

  useEffect(() => {
    // 关键词变了（含清空）：之前在途的请求一律作废。
    const seq = ++latest.current;
    if (!enabled || !keyword) return;
    const timer = setTimeout(() => {
      void fetchColleagueList(keyword).then((result) => {
        if (seq !== latest.current) return;
        if (result.status === "ok") {
          setSearch({ keyword, items: toPicks(result.items), failed: false });
        } else {
          // 个人账号（unavailable）本来就没有同事可选，不算失败。
          setSearch({ keyword, items: null, failed: result.status === "failed" });
        }
      });
    }, COLLEAGUE_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [enabled, keyword]);

  if (!enabled) return EMPTY;
  const current = keyword && search?.keyword === keyword ? search : null;
  if (current?.items) return { items: current.items, remote: true, searchFailed: false };
  return { items: firstPage, remote: false, searchFailed: Boolean(current?.failed) };
}
