//! Linux 上 `\` 不是路径分隔符：清单路径要按换成 `/` 之后的形式判定，结果与 Windows 一致。
use super::*;

#[test]
fn safe_relative_rejects_backslash_traversal_and_absolute_forms() {
    for value in [
        r"payload\..\a",
        r"payload\ui\..\..\x",
        r"..\a",
        r"\payload\a",
        r"payload/ui\..\..\x",
    ] {
        assert!(!safe_relative(Path::new(value)), "{value} 应被拒绝");
    }
}

#[test]
fn safe_relative_keeps_accepting_plain_and_backslash_separated_paths() {
    for value in [
        "payload/ui/index.html",
        r"payload\ui\index.html",
        "payload/ui/a b.txt",
    ] {
        assert!(safe_relative(Path::new(value)), "{value} 应通过");
    }
}

#[test]
fn safe_payload_path_applies_backslash_rule() {
    for (value, expected) in [
        (r"payload\..\a", false),
        (r"payload/ui\..\..\x", false),
        (r"payload\ui\index.html", true),
    ] {
        assert_eq!(safe_payload_path(value), expected, "{value}");
    }
}
