/**
 * 人名显示与搜索的唯一规则（Q-315，用户 12-02 定）。
 *
 * - 显示名：真名 > 昵称 > 用户名，各自去掉首尾空白后取第一个非空的。个人账号没有企业昵称，
 *   它的「昵称」就是用户在资料里自己填的 `users.real_name`，因此同一条规则也成立。
 * - 搜索：真名、昵称、用户名任意一个包含关键词（不分大小写）都算命中。
 *
 * 宿主 `collab/share/colleagues.rs` 的 `Colleague::display_name` 与 UB 服务端拼名用同一顺序，
 * 改顺序时三处一起改。
 */

/** 一个人的三种名字；来源字段缺失时传 `null` / `undefined` 即可。 */
export interface PersonNames {
  realName?: string | null;
  nickname?: string | null;
  username?: string | null;
}

/** UB 原始字段形状（`/colleagues` 等），下划线命名。 */
export interface WirePersonNames {
  real_name?: string | null;
  nickname?: string | null;
  username?: string | null;
}

function clean(value: string | null | undefined): string {
  return value?.trim() ?? "";
}

/** 按优先级排好的三种名字（已去空白，可能含空串）。 */
function ordered(names: PersonNames): string[] {
  return [clean(names.realName), clean(names.nickname), clean(names.username)];
}

/** 显示名；三种名字都为空时返回空串，由调用方决定兜底文案。 */
export function personDisplayName(names: PersonNames): string {
  return ordered(names).find((name) => name.length > 0) ?? "";
}

/** 参与搜索的名字：去空白、去空串、去重，顺序同显示优先级。 */
export function personSearchNames(names: PersonNames): string[] {
  return [...new Set(ordered(names).filter((name) => name.length > 0))];
}

/** UB 下划线字段转成 `PersonNames`。 */
export function fromWireNames(wire: WirePersonNames): PersonNames {
  return { realName: wire.real_name, nickname: wire.nickname, username: wire.username };
}

/** 关键词规整：去空白、转小写；空串表示不过滤。 */
export function normalizeNameKeyword(keyword: string): string {
  return keyword.trim().toLowerCase();
}

/** 任意一个名字包含关键词即命中；关键词为空时一律命中。 */
export function namesMatch(names: readonly string[], keyword: string): boolean {
  const needle = normalizeNameKeyword(keyword);
  if (!needle) return true;
  return names.some((name) => name.toLowerCase().includes(needle));
}
