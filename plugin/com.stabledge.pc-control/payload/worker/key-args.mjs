/* pc.key 的参数归一（pc.key 和 batch 里的 key 步骤共用）。
 * 应用会把名为 `key` 的字段的值当作密钥脱敏，替换成 "[REDACTED]"，所以首选参数是 `name`；`key` 是与之等价的兼容别名，长期保留。
 * 两个都传时以 name 为准。发给宿主的参数只带 name；宿主返回 {pressed, times}，结果里没有名为 key 的字段。 */

export const KEY_NAME_FIELD = "name";
export const KEY_ALIAS_FIELD = "key";
/* 应用脱敏后的占位值：键名正好是它，说明真实键名已经丢了 */
export const REDACTED_VALUE = "[REDACTED]";
export const MSG_KEY_REDACTED = "键名被应用的脱敏替换了：请改用 pc.key {name: ...} 或 pc.hotkey {keys: [...]}";
const CODE_BAD_ARGS = "BAD_ARGS";

/* 有效键名：name 优先，其次 key；都没有返回 undefined */
export function keyName(input) {
  const n = input?.[KEY_NAME_FIELD];
  return n !== undefined && n !== null ? n : input?.[KEY_ALIAS_FIELD];
}

/* 归一成发给宿主的参数 {name, ...其余}；键名是脱敏占位值时抛 BAD_ARGS */
export function normalizeKeyArgs(input, makeError) {
  const name = keyName(input);
  if (name === REDACTED_VALUE) throw makeError(CODE_BAD_ARGS, MSG_KEY_REDACTED);
  const rest = { ...(input || {}) };
  delete rest[KEY_ALIAS_FIELD];
  return name === undefined ? rest : { ...rest, [KEY_NAME_FIELD]: name };
}
