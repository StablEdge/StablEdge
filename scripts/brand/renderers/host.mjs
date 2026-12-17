// 宿主渲染器：写出 src-tauri/src/brand/generated.rs（显示名与是否默认品牌）。
// 只放显示层常量；身份层（数据目录、Run 值名等）0.4.6 锁定，不在这里。
import { GENERATED, GENERATED_NOTICE } from "../constants.mjs";

const HEX_RADIX = 16;
const RUST_ESCAPES = Object.freeze({
  "\\": "\\\\",
  '"': '\\"',
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
});
/** C0 控制字符上界（不含）与 DEL：这些字符写成 `\u{..}` 转义。 */
const CONTROL_LIMIT = 0x20;
const DELETE_CHAR = 0x7f;
const isControl = (code) => code < CONTROL_LIMIT || code === DELETE_CHAR;

/** JS 字符串 → Rust 字符串字面量（含引号）。 */
export function rustString(value) {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0);
    if (RUST_ESCAPES[char]) out += RUST_ESCAPES[char];
    else if (isControl(code)) out += `\\u{${code.toString(HEX_RADIX)}}`;
    else out += char;
  }
  return `"${out}"`;
}

export function render(brand) {
  const content = [
    `//! ${GENERATED_NOTICE}。字段说明见 docs/品牌配置.md。`,
    "",
    "/// 用户可见的产品名：窗口标题、托盘提示、托盘「退出」兜底文案、崩溃提示等。",
    `pub const DISPLAY_NAME: &str = ${rustString(brand.displayName)};`,
    "/// 是否默认品牌（取 brand.isDefault）。只给 `brand` 模块的覆盖 helper 用。",
    `pub const IS_DEFAULT: bool = ${brand.isDefault};`,
    "",
  ].join("\n");
  return [{ path: GENERATED.HOST_RS, content }];
}
