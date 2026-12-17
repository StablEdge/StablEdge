/**
 * 会话挂点（设计附录 A.1b，归批 1；批 2 经 registerSessionHooks 注册草稿实现，批 1 之后不再改本文件）。
 *
 * readBlocks 和懒取值表每格先问 overlayCell，块内并上 overlayRows；显示值编码统一由 encodeCell 做。
 * BaseCell = { v, t: "n"|"s"|"b"|"e"|"str"|"", f: string|null, s: number }
 */

const HOOK_NAMES = Object.freeze(["overlayCell", "overlayRows", "overlayExtent", "onRebase", "onClose"]);

/** 默认实现：没有草稿。 */
const defaults = Object.freeze({
  /** @returns {object|null|undefined} 原值；null = 清空且无样式；undefined = 没有覆盖 */
  overlayCell: (_session, _sheetId, _r, _c) => undefined,
  /** @returns {{ r: number, cells: object[] }[]} 文件里没有、只在草稿里有的格 */
  overlayRows: (_session, _sheetId, _r0, _r1, _c0, _c1) => [],
  /**
   * 草稿里所有格的范围（0 基、闭区间的最后下标），sheetData 的 maxRow / maxCol 取它和文件范围的较大值。
   * A.8 11-19 15:0x 追加。
   * @returns {{ maxRow: number, maxCol: number } | null} null = 没有草稿格
   */
  overlayExtent: (_session, _sheetId) => null,
  /** 原地换底稿后。 */
  onRebase: (_session) => {},
  /** 会话关闭时（含临时会话）。 */
  onClose: (_session) => {},
});

/** 调用方一律经这个对象调，不缓存函数引用（注册可能晚于 import）。 */
export const sessionHooks = { ...defaults };

/**
 * 注册挂点；只认 HOOK_NAMES 里的名字，传了别的或不是函数直接抛错（拼错名字不能静默失效）。
 * @param {Partial<typeof defaults>} partial
 */
export function registerSessionHooks(partial) {
  for (const [name, fn] of Object.entries(partial ?? {})) {
    if (!HOOK_NAMES.includes(name)) throw new TypeError(`xlsx-session-hooks: unknown hook ${name}`);
    if (typeof fn !== "function") throw new TypeError(`xlsx-session-hooks: ${name} must be a function`);
    sessionHooks[name] = fn;
  }
}
