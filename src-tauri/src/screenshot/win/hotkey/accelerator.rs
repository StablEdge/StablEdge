//! 快捷键字符串的解析、规范化与校验（纯逻辑）。
//!
//! 写法 `Mod+Mod+Key`，大小写不限；规范化后修饰键顺序固定为 `Ctrl` `Alt` `Shift` `Win`，
//! 例：`Alt+A`、`Ctrl+Alt+A`、`Ctrl+Shift+X`。规则：
//! - 必须含 `Ctrl` / `Alt` / `Win` 之一：只按 Shift 或不按修饰键会和正常打字抢键；
//! - 键只允许 `A-Z`、`0-9`、`F1-F24`，且只能有一个、写在最后；
//! - 空字符串 = 不用快捷键。

/// 修饰键位，取值与系统 `RegisterHotKey` 的 `MOD_*` 相同，Win32 层直接透传。
pub(crate) const MOD_ALT: u32 = 0x0001;
pub(crate) const MOD_CONTROL: u32 = 0x0002;
pub(crate) const MOD_SHIFT: u32 = 0x0004;
pub(crate) const MOD_WIN: u32 = 0x0008;

/// 规范化输出的修饰键顺序与名字。
const MODIFIER_ORDER: [(u32, &str); 4] = [
    (MOD_CONTROL, "Ctrl"),
    (MOD_ALT, "Alt"),
    (MOD_SHIFT, "Shift"),
    (MOD_WIN, "Win"),
];
/// 至少要有其中之一。
const REQUIRED_MODIFIERS: u32 = MOD_CONTROL | MOD_ALT | MOD_WIN;

const SEPARATOR: char = '+';
/// 虚拟键码：字母、数字与字符码相同；F1 起连续编号。
const VK_F1: u32 = 0x70;
const FUNCTION_KEY_MAX: u32 = 24;
const FUNCTION_KEY_PREFIX: char = 'F';

/// 一个合法的组合键。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct Accelerator {
    /// `MOD_*` 位或。
    pub(crate) modifiers: u32,
    /// 虚拟键码。
    pub(crate) vk: u32,
}

/// 快捷键字符串不合规则。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct InvalidHotkey;

impl std::fmt::Display for InvalidHotkey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("hotkey needs Ctrl, Alt or Win plus one key in A-Z, 0-9 or F1-F24")
    }
}

impl std::error::Error for InvalidHotkey {}

fn modifier_bit(name: &str) -> Option<u32> {
    match name.to_ascii_lowercase().as_str() {
        "ctrl" | "control" => Some(MOD_CONTROL),
        "alt" => Some(MOD_ALT),
        "shift" => Some(MOD_SHIFT),
        "win" | "super" => Some(MOD_WIN),
        _ => None,
    }
}

fn key_code(name: &str) -> Option<u32> {
    let upper = name.to_ascii_uppercase();
    let mut chars = upper.chars();
    match (chars.next(), chars.next()) {
        (Some(c), None) if c.is_ascii_uppercase() || c.is_ascii_digit() => Some(u32::from(c)),
        (Some(FUNCTION_KEY_PREFIX), Some(_)) => {
            let digits = &upper[1..];
            if digits.starts_with('0') || !digits.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            let number: u32 = digits.parse().ok()?;
            if !(1..=FUNCTION_KEY_MAX).contains(&number) {
                return None;
            }
            Some(VK_F1 + number - 1)
        }
        _ => None,
    }
}

fn key_name(vk: u32) -> String {
    if (VK_F1..VK_F1 + FUNCTION_KEY_MAX).contains(&vk) {
        return format!("{FUNCTION_KEY_PREFIX}{}", vk - VK_F1 + 1);
    }
    char::from_u32(vk).map(String::from).unwrap_or_default()
}

/// 解析快捷键；`""`（含只有空白）返回 `None` = 不用快捷键。
pub(crate) fn parse(input: &str) -> Result<Option<Accelerator>, InvalidHotkey> {
    let input = input.trim();
    if input.is_empty() {
        return Ok(None);
    }
    let parts: Vec<&str> = input.split(SEPARATOR).map(str::trim).collect();
    let Some((key, modifiers)) = parts.split_last() else {
        return Err(InvalidHotkey);
    };
    let mut bits = 0;
    for name in modifiers {
        let bit = modifier_bit(name).ok_or(InvalidHotkey)?;
        if bits & bit != 0 {
            return Err(InvalidHotkey);
        }
        bits |= bit;
    }
    if bits & REQUIRED_MODIFIERS == 0 {
        return Err(InvalidHotkey);
    }
    let vk = key_code(key).ok_or(InvalidHotkey)?;
    Ok(Some(Accelerator {
        modifiers: bits,
        vk,
    }))
}

/// 规范化写法；`None` = 不用快捷键，输出 `""`。
pub(crate) fn format(accelerator: Option<Accelerator>) -> String {
    let Some(accelerator) = accelerator else {
        return String::new();
    };
    let mut parts: Vec<String> = MODIFIER_ORDER
        .iter()
        .filter(|(bit, _)| accelerator.modifiers & bit != 0)
        .map(|(_, name)| (*name).to_owned())
        .collect();
    parts.push(key_name(accelerator.vk));
    parts.join(&SEPARATOR.to_string())
}

/// 校验并规范化：`" alt + a "` → `"Alt+A"`，`""` → `""`。
pub(crate) fn normalize(input: &str) -> Result<String, InvalidHotkey> {
    parse(input).map(format)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_case_spacing_and_modifier_order() {
        assert_eq!(normalize("alt+a"), Ok("Alt+A".to_owned()));
        assert_eq!(
            normalize(" shift + ctrl + x "),
            Ok("Ctrl+Shift+X".to_owned())
        );
        assert_eq!(
            normalize("Win+Alt+Ctrl+Shift+9"),
            Ok("Ctrl+Alt+Shift+Win+9".to_owned())
        );
        assert_eq!(normalize("control+f12"), Ok("Ctrl+F12".to_owned()));
        assert_eq!(normalize("Super+F1"), Ok("Win+F1".to_owned()));
    }

    #[test]
    fn empty_means_disabled() {
        assert_eq!(parse(""), Ok(None));
        assert_eq!(parse("   "), Ok(None));
        assert_eq!(normalize(""), Ok(String::new()));
    }

    #[test]
    fn maps_to_virtual_key_codes() {
        let alt_a = parse("Alt+A").unwrap().unwrap();
        assert_eq!(
            alt_a,
            Accelerator {
                modifiers: MOD_ALT,
                vk: 0x41
            }
        );
        assert_eq!(parse("Ctrl+0").unwrap().unwrap().vk, 0x30);
        assert_eq!(parse("Ctrl+F1").unwrap().unwrap().vk, 0x70);
        assert_eq!(parse("Ctrl+F24").unwrap().unwrap().vk, 0x87);
        assert_eq!(
            parse("Ctrl+Shift+Z").unwrap().unwrap().modifiers,
            MOD_CONTROL | MOD_SHIFT
        );
    }

    #[test]
    fn needs_ctrl_alt_or_win() {
        for input in ["A", "Shift+A", "F5", "Shift+F5"] {
            assert_eq!(parse(input), Err(InvalidHotkey), "{input}");
        }
    }

    #[test]
    fn rejects_keys_outside_the_allowed_set() {
        for input in [
            "Alt+F0",
            "Alt+F25",
            "Alt+F01",
            "Alt+Space",
            "Alt+Enter",
            "Alt+-",
            "Alt+AB",
            "Alt+é",
            "Alt+Fx",
            "Alt+F4294967295",
        ] {
            assert_eq!(parse(input), Err(InvalidHotkey), "{input}");
        }
    }

    #[test]
    fn rejects_malformed_chords() {
        for input in [
            "Alt+",
            "+A",
            "Alt++A",
            "Alt+Alt+A",
            "Ctrl+Control+A",
            "Alt+A+B",
            "Alt+A+Ctrl",
            "Hyper+A",
            "Alt",
        ] {
            assert_eq!(parse(input), Err(InvalidHotkey), "{input}");
        }
    }

    #[test]
    fn format_round_trips() {
        for input in [
            "Alt+A",
            "Ctrl+Alt+A",
            "Ctrl+Shift+X",
            "Win+F24",
            "Ctrl+Alt+Shift+Win+7",
        ] {
            assert_eq!(normalize(input), Ok(input.to_owned()));
        }
    }
}
