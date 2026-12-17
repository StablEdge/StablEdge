use super::*;

fn candidate(identity: &str, name: &str) -> HandlerCandidate {
    HandlerCandidate {
        identity: identity.to_string(),
        name: name.to_string(),
        icon: None,
        is_default: false,
    }
}

#[test]
fn tokens_are_stable_opaque_and_hex() {
    let token = token_of("C:\\Program Files\\WPS\\wps.exe\u{1f}WPS Office");
    assert_eq!(token.len(), TOKEN_HEX_LEN);
    assert!(is_well_formed_token(&token));
    assert_eq!(
        token,
        token_of("C:\\Program Files\\WPS\\wps.exe\u{1f}WPS Office")
    );
    assert!(
        !token.contains("wps"),
        "token must not leak the program path"
    );
    assert_ne!(token, token_of("com.microsoft.Word"));
}

#[test]
fn only_tokens_of_current_candidates_are_accepted() {
    let candidates = vec![candidate("a.exe", "A"), candidate("b.exe", "B")];
    let b = token_of("b.exe");
    assert_eq!(select_by_token(&candidates, &b), Some(1));
}

#[test]
fn tampered_tokens_are_rejected() {
    let candidates = vec![candidate("a.exe", "A")];
    let good = token_of("a.exe");
    // 改一位。
    let mut flipped: Vec<u8> = good.clone().into_bytes();
    flipped[0] = if flipped[0] == b'0' { b'1' } else { b'0' };
    let flipped = String::from_utf8(flipped).unwrap();
    for forged in [
        flipped.as_str(),
        &good[..TOKEN_HEX_LEN - 1],
        &good.to_uppercase(),
        "C:\\Windows\\System32\\cmd.exe",
        "",
        &format!("{good}00"),
    ] {
        assert_eq!(select_by_token(&candidates, forged), None, "{forged}");
    }
    // 程序已不在候选里（卸载 / 不属于这个类型）。
    assert_eq!(select_by_token(&[candidate("b.exe", "B")], &good), None);
}

#[test]
fn infos_expose_token_but_not_identity() {
    let info = to_info(HandlerCandidate {
        is_default: true,
        ..candidate("C:\\Apps\\Word.exe", "Word")
    });
    assert_eq!(info.token, token_of("C:\\Apps\\Word.exe"));
    assert_eq!(info.name, "Word");
    assert!(info.is_default);
    let json = serde_json::to_string(&info).unwrap();
    assert!(!json.contains("Apps"), "{json}");
}

#[test]
fn duplicate_registrations_are_merged() {
    let merged = dedupe(vec![
        candidate("a", "A"),
        candidate("b", "B"),
        candidate("a", "A2"),
    ]);
    assert_eq!(merged.len(), 2);
    assert_eq!(merged[0].name, "A");
}

#[test]
fn executables_and_odd_extensions_get_no_handlers() {
    for path in [
        "setup.exe",
        "run.BAT",
        "x.ps1",
        "a.exe.",
        "README",
        "a.",
        "x.a b",
        "x.toolongextensiontoolongextensionxx",
    ] {
        assert_eq!(offered_ext(Path::new(path)), None, "{path}");
    }
    assert_eq!(
        offered_ext(Path::new("D:/a/Report.DOCX")),
        Some("docx".into())
    );
    assert_eq!(offered_ext(Path::new("x.tar-gz")), Some("tar-gz".into()));
}

#[test]
fn open_requests_are_checked_before_enumerating() {
    let dir = tempfile::tempdir().unwrap();
    let doc = dir.path().join("a.docx");
    std::fs::write(&doc, b"x").unwrap();
    let exe = dir.path().join("a.exe");
    std::fs::write(&exe, b"x").unwrap();
    let good = token_of("whatever");

    assert_eq!(check_open_request("t", &doc, &good).unwrap(), "docx");
    let missing = check_open_request("t", &dir.path().join("no.docx"), &good).unwrap_err();
    assert_eq!(missing.code, SerializableError::validation("").code);
    let blocked = check_open_request("t", &exe, &good).unwrap_err();
    assert_eq!(blocked.code, exec_guard::FS_OPEN_EXECUTABLE_BLOCKED);
    let forged = check_open_request("t", &doc, "../../cmd.exe").unwrap_err();
    assert_eq!(forged.code, FS_OPEN_HANDLER_UNAVAILABLE);
}

#[cfg(target_os = "windows")]
#[test]
fn windows_lists_handlers_for_text_files() {
    let handlers = platform::list("txt").expect("enumerate .txt handlers");
    assert!(
        !handlers.is_empty(),
        "Windows always registers Notepad for .txt"
    );
    assert!(handlers.iter().all(|h| !h.name.is_empty()));
}

#[cfg(target_os = "windows")]
#[tokio::test]
async fn windows_forged_tokens_never_invoke_anything() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("note.txt");
    std::fs::write(&file, b"x").unwrap();
    for forged in [
        "0".repeat(TOKEN_HEX_LEN),
        token_of("C:\\Windows\\System32\\cmd.exe"),
    ] {
        let error = open_checked("t", file.clone(), forged).await.unwrap_err();
        assert_eq!(error.code, FS_OPEN_HANDLER_UNAVAILABLE);
    }
}
