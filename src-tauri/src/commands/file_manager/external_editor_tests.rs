use super::*;

#[test]
fn editor_ids_are_unique() {
    let mut ids: Vec<_> = EDITORS.iter().map(|e| e.id).collect();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), EDITORS.len());
}

#[test]
fn goto_args_follow_each_editor_convention() {
    let p = Path::new("demo.py");
    assert_eq!(
        goto_args(GotoStyle::VsCode, p, Some(12)),
        ["--goto", "demo.py:12"]
    );
    assert_eq!(
        goto_args(GotoStyle::JetBrains, p, Some(12)),
        ["--line", "12", "demo.py"]
    );
    assert_eq!(goto_args(GotoStyle::Sublime, p, Some(3)), ["demo.py:3"]);
    assert_eq!(
        goto_args(GotoStyle::NotepadPlusPlus, p, Some(3)),
        ["-n3", "demo.py"]
    );
    assert_eq!(goto_args(GotoStyle::JetBrains, p, None), ["demo.py"]);
    assert_eq!(goto_args(GotoStyle::Plain, p, Some(7)), ["demo.py"]);
    let wps = |name: &str| goto_args(GotoStyle::Wps, Path::new(name), Some(3));
    assert_eq!(wps("a.docx"), ["/prometheus", "/wps", "a.docx"]);
    assert_eq!(wps("a.XLSX"), ["/prometheus", "/et", "a.XLSX"]);
    assert_eq!(wps("a.pptx"), ["/prometheus", "/wpp", "a.pptx"]);
}

#[cfg(target_os = "windows")]
#[test]
fn versioned_dir_picks_numerically_newest() {
    let root = tempfile::tempdir().unwrap();
    for ver in ["9.9.0", "12.1.0.28505", "addons"] {
        let dir = root.path().join(ver).join("office6");
        std::fs::create_dir_all(&dir).unwrap();
        if ver != "addons" {
            std::fs::write(dir.join("wps.exe"), b"").unwrap();
        }
    }
    let versioned = VersionedDir {
        root: "",
        prefix: "",
        exe: r"office6\wps.exe",
    };
    let found = newest_versioned(root.path(), versioned).unwrap();
    assert!(found.starts_with(root.path().join("12.1.0.28505")));
}

#[test]
fn office_apps_only_apply_to_their_document_types() {
    let dir = tempfile::tempdir().unwrap();
    let docx = dir.path().join("报告.DOCX");
    let code = dir.path().join("main.c");
    std::fs::write(&docx, b"x").unwrap();
    std::fs::write(&code, b"x").unwrap();
    let spec = |id: &str| EDITORS.iter().find(|e| e.id == id).unwrap();
    assert!(applies_to(spec("wps"), &docx));
    assert!(applies_to(spec("msword"), &docx));
    assert!(!applies_to(spec("msexcel"), &docx));
    assert!(!applies_to(spec("wps"), &code));
    assert!(!applies_to(spec("wps"), dir.path()));
    assert!(applies_to(spec("vscode"), &code));
}
