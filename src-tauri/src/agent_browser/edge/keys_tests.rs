//! 按键表单测：每一类键生成的 CDP 参数（type / windowsVirtualKeyCode / code / text /
//! modifiers）与未知键报错。

use super::*;

/// 取 keyDown / rawKeyDown 与 keyUp 两条命令，并断言都走 `Input.dispatchKeyEvent`。
fn down_up(key: &str) -> (Value, Value) {
    let commands = key_commands(key).unwrap_or_else(|e| panic!("{key:?}: {e:?}"));
    assert_eq!(commands.len(), 2, "{key:?}");
    for c in &commands {
        assert_eq!(c.method, CDP_DISPATCH_KEY_EVENT, "{key:?}");
    }
    (commands[0].params.clone(), commands[1].params.clone())
}

/// 断言一次按键：按下事件类型、DOM key、code、虚拟键码、text、修饰位；keyUp 同码不带 text。
fn assert_stroke(
    key: &str,
    event: &str,
    dom_key: &str,
    code: &str,
    vk: u32,
    text: Option<&str>,
    modifiers: u32,
) {
    let (down, up) = down_up(key);
    assert_eq!(down["type"], event, "{key:?}");
    assert_eq!(down["key"], dom_key, "{key:?}");
    assert_eq!(down["code"], code, "{key:?}");
    assert_eq!(down["windowsVirtualKeyCode"], vk, "{key:?}");
    assert_eq!(down["nativeVirtualKeyCode"], vk, "{key:?}");
    assert_eq!(down["modifiers"], modifiers, "{key:?}");
    match text {
        Some(t) => {
            assert_eq!(down["text"], t, "{key:?}");
            assert_eq!(down["unmodifiedText"], t, "{key:?}");
        }
        None => {
            assert!(down.get("text").is_none(), "{key:?}");
            assert!(down.get("unmodifiedText").is_none(), "{key:?}");
        }
    }
    assert_eq!(up["type"], EVENT_KEY_UP, "{key:?}");
    assert_eq!(up["key"], dom_key, "{key:?}");
    assert_eq!(up["code"], code, "{key:?}");
    assert_eq!(up["windowsVirtualKeyCode"], vk, "{key:?}");
    assert_eq!(up["modifiers"], modifiers, "{key:?}");
    assert!(up.get("text").is_none(), "{key:?}");
}

#[test]
fn enter_and_space_are_key_down_with_text() {
    assert_stroke("Enter", EVENT_KEY_DOWN, "Enter", "Enter", 13, Some("\r"), 0);
    assert_stroke("Space", EVENT_KEY_DOWN, " ", "Space", 32, Some(" "), 0);
    assert_stroke(" ", EVENT_KEY_DOWN, " ", "Space", 32, Some(" "), 0);
}

#[test]
fn editing_keys_are_raw_key_down_without_text() {
    for (key, vk) in [("Tab", 9), ("Escape", 27), ("Backspace", 8), ("Delete", 46)] {
        assert_stroke(key, EVENT_RAW_KEY_DOWN, key, key, vk, None, 0);
    }
}

#[test]
fn arrow_keys_are_raw_key_down_with_vk_and_code() {
    for (key, vk) in [
        ("ArrowLeft", 37),
        ("ArrowUp", 38),
        ("ArrowRight", 39),
        ("ArrowDown", 40),
    ] {
        assert_stroke(key, EVENT_RAW_KEY_DOWN, key, key, vk, None, 0);
    }
}

#[test]
fn navigation_keys_are_raw_key_down() {
    for (key, vk) in [("Home", 36), ("End", 35), ("PageUp", 33), ("PageDown", 34)] {
        assert_stroke(key, EVENT_RAW_KEY_DOWN, key, key, vk, None, 0);
    }
}

#[test]
fn named_keys_accept_aliases_case_insensitively() {
    assert_stroke("enter", EVENT_KEY_DOWN, "Enter", "Enter", 13, Some("\r"), 0);
    assert_stroke("Esc", EVENT_RAW_KEY_DOWN, "Escape", "Escape", 27, None, 0);
    assert_stroke(
        "left",
        EVENT_RAW_KEY_DOWN,
        "ArrowLeft",
        "ArrowLeft",
        37,
        None,
        0,
    );
    assert_stroke(
        "PAGEDOWN",
        EVENT_RAW_KEY_DOWN,
        "PageDown",
        "PageDown",
        34,
        None,
        0,
    );
}

#[test]
fn lowercase_letters_use_key_code_without_shift() {
    assert_stroke("x", EVENT_KEY_DOWN, "x", "KeyX", 88, Some("x"), 0);
    assert_stroke("a", EVENT_KEY_DOWN, "a", "KeyA", 65, Some("a"), 0);
}

#[test]
fn uppercase_letters_carry_shift_modifier() {
    assert_stroke(
        "X",
        EVENT_KEY_DOWN,
        "X",
        "KeyX",
        88,
        Some("X"),
        MODIFIER_SHIFT,
    );
    assert_stroke("Z", EVENT_KEY_DOWN, "Z", "KeyZ", 90, Some("Z"), 8);
}

#[test]
fn digits_use_digit_code() {
    assert_stroke("1", EVENT_KEY_DOWN, "1", "Digit1", 49, Some("1"), 0);
    assert_stroke("0", EVENT_KEY_DOWN, "0", "Digit0", 48, Some("0"), 0);
    assert_stroke("9", EVENT_KEY_DOWN, "9", "Digit9", 57, Some("9"), 0);
}

#[test]
fn punctuation_uses_us_layout_codes() {
    assert_stroke(".", EVENT_KEY_DOWN, ".", "Period", 190, Some("."), 0);
    assert_stroke(";", EVENT_KEY_DOWN, ";", "Semicolon", 186, Some(";"), 0);
    assert_stroke("/", EVENT_KEY_DOWN, "/", "Slash", 191, Some("/"), 0);
    assert_stroke("'", EVENT_KEY_DOWN, "'", "Quote", 222, Some("'"), 0);
    assert_stroke(":", EVENT_KEY_DOWN, ":", "Semicolon", 186, Some(":"), 8);
    assert_stroke("!", EVENT_KEY_DOWN, "!", "Digit1", 49, Some("!"), 8);
    assert_stroke("?", EVENT_KEY_DOWN, "?", "Slash", 191, Some("?"), 8);
    assert_stroke("\"", EVENT_KEY_DOWN, "\"", "Quote", 222, Some("\""), 8);
}

#[test]
fn every_printable_ascii_char_maps_to_a_real_key() {
    for byte in 0x20u8..=0x7E {
        let ch = char::from(byte).to_string();
        let (down, up) = down_up(&ch);
        assert_eq!(down["type"], EVENT_KEY_DOWN, "{ch:?}");
        assert_eq!(down["text"], ch.as_str(), "{ch:?}");
        assert_ne!(down["windowsVirtualKeyCode"], 0, "{ch:?}");
        assert_ne!(down["code"], ch.as_str(), "{ch:?}");
        assert_eq!(up["type"], EVENT_KEY_UP, "{ch:?}");
    }
}

#[test]
fn non_ascii_char_is_inserted_as_text() {
    for key in ["中", "é", "😀"] {
        let commands = key_commands(key).unwrap();
        assert_eq!(commands.len(), 1, "{key:?}");
        assert_eq!(commands[0].method, CDP_INSERT_TEXT, "{key:?}");
        assert_eq!(commands[0].params, json!({ "text": key }), "{key:?}");
    }
}

#[test]
fn unknown_keys_are_rejected_without_events() {
    for key in ["", "F13", "Control+a", "ab", "\n", "\u{7}", "中文"] {
        let err = key_commands(key).expect_err(key);
        assert_eq!(err, UnsupportedKey(key.to_string()));
        assert!(
            err.sentence().starts_with("press_key 不支持按键 "),
            "{key:?}"
        );
    }
    assert!(UnsupportedKey("F13".into()).sentence().contains("\"F13\""));
}
