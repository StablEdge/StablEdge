//! `safe_relative` 越权用例：按 `/` 逐段校验，Windows 与类 Unix 判定一致。

use super::*;

const REJECTED: &[&str] = &[
    r"payload\..\a",
    "payload/../a",
    "payload/./a",
    "/payload/a",
    r"\payload\a",
    r"C:\x",
    "C:x",
    "payload//a",
    "payload/a/",
    "payload/a:b",
    r"\\?\C:\x",
    "",
    "..",
    ".",
    "payload/..",
    "payload/a::$DATA",
    "payload/a\0b",
];

const ACCEPTED: &[&str] = &[
    "payload/ui/index.html",
    r"payload\ui\a.js",
    "payload/worker/main.py",
    "payload/resources/a.b/c..d.txt",
    "payload/.hidden",
];

#[test]
fn unsafe_manifest_paths_are_rejected() {
    for value in REJECTED {
        assert!(!safe_relative_str(value), "{value:?} must be rejected");
        assert!(
            !safe_relative(Path::new(value)),
            "{value:?} must be rejected"
        );
    }
}

#[test]
fn ordinary_manifest_paths_still_pass() {
    for value in ACCEPTED {
        assert!(safe_relative_str(value), "{value:?} must pass");
        assert!(safe_relative(Path::new(value)), "{value:?} must pass");
    }
    assert!(safe_payload_path(r"payload\ui\a.js"));
    assert!(safe_workspace_entrypoint("payload/ui/index.html"));
}

#[test]
fn payload_prefix_does_not_hide_traversal() {
    for value in REJECTED.iter().filter(|value| value.starts_with("payload")) {
        assert!(!safe_payload_path(value), "{value:?} must be rejected");
    }
}
