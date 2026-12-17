//! 外部编辑器：命令解析、三种结局（改了、没改、失败）、临时文件用完即删、没找到编辑器。
//! 不真起编辑器进程（平台无关的假编辑器不好找），编辑这一步用闭包代替。

use super::*;
use std::cell::RefCell;

fn owned(parts: &[&str]) -> Vec<String> {
    parts.iter().map(|s| s.to_string()).collect()
}

#[test]
fn split_command_handles_args_and_quotes() {
    assert_eq!(split_command("vim"), owned(&["vim"]));
    assert_eq!(
        split_command("  code   --wait "),
        owned(&["code", "--wait"])
    );
    assert_eq!(
        split_command(r#""C:\Program Files\Editor\ed.exe" -n"#),
        owned(&[r"C:\Program Files\Editor\ed.exe", "-n"])
    );
    assert_eq!(
        split_command("'/opt/my editor/bin/ed' +1"),
        owned(&["/opt/my editor/bin/ed", "+1"])
    );
    assert_eq!(split_command(r#"ed """#), owned(&["ed", ""]));
    assert!(split_command("   ").is_empty());
    assert!(split_command("").is_empty());
}

#[test]
fn visual_wins_and_blank_values_fall_through() {
    assert_eq!(
        editor_command(Some("hx".into()), Some("nano".into())),
        Some(owned(&["hx"]))
    );
    assert_eq!(
        editor_command(Some("  ".into()), Some("nano -w".into())),
        Some(owned(&["nano", "-w"]))
    );
    assert_eq!(
        editor_command(None, Some("nano".into())),
        Some(owned(&["nano"]))
    );
    assert_eq!(editor_command(None, None), None);
    assert_eq!(editor_command(Some(String::new()), Some(" ".into())), None);
}

#[test]
fn changed_content_is_returned_and_the_temp_file_is_removed() {
    let seen = RefCell::new(None::<PathBuf>);
    let outcome = edit_with("old\n", ".md", |path| {
        assert_eq!(fs::read_to_string(path).unwrap(), "old\n");
        assert_eq!(path.extension().and_then(|e| e.to_str()), Some("md"));
        assert!(path.starts_with(std::env::temp_dir()));
        fs::write(path, "新内容\n").unwrap();
        *seen.borrow_mut() = Some(path.to_path_buf());
        Ok(())
    });
    assert_eq!(outcome, Ok(EditOutcome::Changed("新内容\n".to_owned())));
    assert!(!seen.into_inner().unwrap().exists());
}

#[test]
fn untouched_content_is_unchanged() {
    let outcome = edit_with("same", "", |_| Ok(()));
    assert_eq!(outcome, Ok(EditOutcome::Unchanged));
}

#[test]
fn editor_failure_is_reported_and_the_temp_file_is_still_removed() {
    let seen = RefCell::new(None::<PathBuf>);
    let outcome = edit_with("draft", ".txt", |path| {
        fs::write(path, "half-written").unwrap();
        *seen.borrow_mut() = Some(path.to_path_buf());
        Err(EditError::Failed { code: Some(1) })
    });
    assert_eq!(outcome, Err(EditError::Failed { code: Some(1) }));
    assert!(!seen.into_inner().unwrap().exists());
}

#[test]
fn non_utf8_result_is_an_io_error() {
    let outcome = edit_with("x", "", |path| {
        fs::write(path, [0xff, 0xfe, 0x00]).unwrap();
        Ok(())
    });
    assert!(matches!(outcome, Err(EditError::Io { .. })));
}

#[test]
fn two_edits_in_a_row_use_different_files() {
    let first = RefCell::new(None::<PathBuf>);
    let second = RefCell::new(None::<PathBuf>);
    let _ = edit_with("a", "", |p| {
        *first.borrow_mut() = Some(p.to_path_buf());
        Ok(())
    });
    let _ = edit_with("a", "", |p| {
        *second.borrow_mut() = Some(p.to_path_buf());
        Ok(())
    });
    assert_ne!(first.into_inner(), second.into_inner());
}

#[test]
fn missing_editor_spawn_is_a_spawn_failure() {
    let path = std::env::temp_dir().join("stabledge-edit-never-opened.txt");
    let command = owned(&["stabledge-no-such-editor-program"]);
    let result = run_editor(&command, &path);
    assert!(
        matches!(result, Err(EditError::SpawnFailed { ref editor, .. }) if editor == "stabledge-no-such-editor-program")
    );
}

#[test]
fn every_error_has_its_own_localized_key() {
    let errors = [
        EditError::Missing,
        EditError::SpawnFailed {
            editor: "ed".into(),
            error: "denied".into(),
        },
        EditError::Failed { code: None },
        EditError::Io {
            error: "disk".into(),
        },
    ];
    let keys: Vec<&str> = errors.iter().map(EditError::key).collect();
    assert_eq!(
        keys,
        vec![MISSING_KEY, SPAWN_FAILED_KEY, FAILED_KEY, IO_FAILED_KEY]
    );
    for error in &errors {
        // 键都在语言包里：渲染出来不会是键名本身。
        assert_ne!(error.message(), error.key());
    }
}
