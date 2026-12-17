//! 安装审批里名字与命令的可见化（src/features/abilities/install-approval/visibleText.ts）：控制字符、零宽字符、
//! bidi 控制符换成字面的 `\uXXXX`，免得手机上看不见或被倒序显示骗过。

/// abilities/install-approval/constants.ts L83 `INVISIBLE_CODE_POINT_RANGES`。
pub const INVISIBLE_CODE_POINT_RANGES: &[(u32, u32)] = &[
    (0x0000, 0x0009),
    (0x000b, 0x001f),
    (0x007f, 0x007f),
    (0x200b, 0x200f),
    (0x202a, 0x202e),
    (0x2060, 0x2064),
    (0x2066, 0x2069),
    (0xfeff, 0xfeff),
];

/// visibleText.ts L14 `toVisibleText`。
pub fn to_visible_text(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        let code = u32::from(c);
        if INVISIBLE_CODE_POINT_RANGES
            .iter()
            .any(|(lo, hi)| (*lo..=*hi).contains(&code))
        {
            out.push_str(&format!("\\u{code:04X}"));
        } else {
            out.push(c);
        }
    }
    out
}
