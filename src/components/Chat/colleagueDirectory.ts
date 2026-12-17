/**
 * 同事目录的 uuid → 同事反查（复用 `/colleagues` 数据层 `fetchColleagueList`，不新增 IPC）。
 *
 * - `lookupColleague(uuid, keyword)`：按关键词搜一次、再按 uuid 精确匹配；结果按 uuid 缓存在模块里，
 *   查不到不缓存（下次再查）。待接入发起人等用。
 * - `loadColleagueRoster()`：空关键词拉一页（最多 `COLLEAGUES_LIMIT` 人），整页缓存；失败或个人账号
 *   缓存为空页，直到 `forgetColleagueRoster()`（消息浮层关闭时调用）——打开一次浮层最多请求一次。
 *   拉到的人同时写进 uuid 缓存。
 *
 * 只是尽力而为：查不到时由调用方显示兜底文案，绝不显示裸 uuid。
 */
import { fetchColleagueList, type ColleagueBrief } from "./colleagueMentions";

const ROSTER_KEYWORD = "";

const byUuid = new Map<string, Promise<ColleagueBrief | null>>();
let roster: Promise<readonly ColleagueBrief[]> | null = null;

export function lookupColleague(uuid: string, keyword: string): Promise<ColleagueBrief | null> {
  const cached = byUuid.get(uuid);
  if (cached) return cached;
  const pending = fetchColleagueList(keyword).then((result) =>
    result.status === "ok" ? (result.items.find((c) => c.user_uuid === uuid) ?? null) : null,
  );
  byUuid.set(uuid, pending);
  // 失败不缓存，下次打开再查。
  void pending.then((found) => {
    if (!found) byUuid.delete(uuid);
  });
  return pending;
}

export function loadColleagueRoster(): Promise<readonly ColleagueBrief[]> {
  if (roster) return roster;
  roster = fetchColleagueList(ROSTER_KEYWORD).then(
    (result) => {
      if (result.status !== "ok") return [];
      for (const item of result.items) {
        if (item.user_uuid && !byUuid.has(item.user_uuid)) {
          byUuid.set(item.user_uuid, Promise.resolve(item));
        }
      }
      return result.items;
    },
    () => [],
  );
  return roster;
}

/** 在已拉到的目录页里按 uuid 找；目录未加载或查不到时返回 null（不发请求）。 */
export async function rosterColleague(uuid: string): Promise<ColleagueBrief | null> {
  const items = await loadColleagueRoster();
  return items.find((c) => c.user_uuid === uuid) ?? null;
}

/** 下次 `loadColleagueRoster` 重新请求（不清 uuid 缓存）。 */
export function forgetColleagueRoster(): void {
  roster = null;
}

/** 测试用：清掉全部缓存。 */
export function resetColleagueDirectory(): void {
  byUuid.clear();
  roster = null;
}
