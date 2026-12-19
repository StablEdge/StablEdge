use super::*;

#[test]
fn exit_codes_are_the_frozen_table() {
    // 这张表是和宿主的契约：只能加行，已有的行不能动。
    let table = [
        (Outcome::Ok, 0, "ok"),
        (Outcome::BadRequest, 10, "bad_request"),
        (Outcome::BadSignature, 11, "bad_signature"),
        (Outcome::BadPackage, 12, "bad_package"),
        (Outcome::NotNewer, 13, "not_newer"),
        (Outcome::BadSystemState, 14, "bad_system_state"),
        (Outcome::UnknownKey, 15, "unknown_key"),
        // 第三笔加的行。在这之前，包被锁住不升报的是 14；旧宿主遇到不认识的 16 按「未知错误」处理。
        (Outcome::PackageHeld, 16, "package_held"),
        (Outcome::PkgManagerBusy, 20, "pkg_manager_busy"),
        (Outcome::InstallFailed, 21, "install_failed"),
        (Outcome::NoSpace, 22, "no_space"),
        (Outcome::InstallIncomplete, 23, "install_incomplete"),
        (Outcome::AlreadyRunning, 30, "already_running"),
    ];
    assert_eq!(table.len(), Outcome::ALL.len());
    for (outcome, code, result) in table {
        assert_eq!(outcome.code(), code, "{outcome:?}");
        assert_eq!(outcome.result(), result, "{outcome:?}");
    }
}

#[test]
fn codes_and_words_are_unique_and_avoid_pkexec_codes() {
    // pkexec 自己用 126（取消）和 127（授权出错）。
    const PKEXEC_CODES: [i32; 2] = [126, 127];
    for (index, outcome) in Outcome::ALL.iter().enumerate() {
        assert!(!PKEXEC_CODES.contains(&outcome.code()), "{outcome:?}");
        assert!(
            outcome
                .result()
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte == b'_'),
            "{outcome:?} 的词必须不需要转义"
        );
        for other in &Outcome::ALL[index + 1..] {
            assert_ne!(outcome.code(), other.code(), "{outcome:?} / {other:?}");
            assert_ne!(outcome.result(), other.result(), "{outcome:?} / {other:?}");
        }
    }
}

#[test]
fn render_is_one_line_with_four_fixed_fields() {
    assert_eq!(
        Report::success().render(),
        "{\"v\":1,\"code\":0,\"result\":\"ok\",\"detail\":\"\"}\n"
    );
    let failure = Report::failure(Failure::new(Outcome::NotNewer, "版本不比已装的高"));
    assert_eq!(
        failure.render(),
        "{\"v\":1,\"code\":13,\"result\":\"not_newer\",\"detail\":\"\"}\n"
    );
    assert_eq!(failure.reason, Some("版本不比已装的高"));
}

#[test]
fn render_with_detail_escapes_quotes_and_backslashes() {
    let report = Report::with_detail(
        Outcome::InstallFailed,
        "没装上",
        b"E: can't open \"C:\\x\"\nline two\n",
    );
    let line = report.render();
    assert_eq!(
        line,
        "{\"v\":1,\"code\":21,\"result\":\"install_failed\",\"detail\":\"E: can't open \\\"C:\\\\x\\\" line two\"}\n"
    );
    assert_eq!(line.matches('\n').count(), 1);
    assert!(line.ends_with('\n'));
}

#[test]
fn sanitize_replaces_control_and_non_ascii_bytes() {
    assert_eq!(sanitize_detail(b""), "");
    assert_eq!(sanitize_detail(b" \n\t\r\n"), "");
    assert_eq!(sanitize_detail(b"a\nb\r\nc\td"), "a b  c d");
    assert_eq!(sanitize_detail(b"a\x00b\x1b[31mc\x7fd"), "a?b?[31mc?d");
    // 非 ASCII：UTF-8 的每个字节各换成一个问号，不合法的字节也一样。
    assert_eq!(sanitize_detail("装a".as_bytes()), "???a");
    assert_eq!(sanitize_detail(b"\xff\xfeok"), "??ok");
    // 结尾的空白先去掉，中间和开头的保留。
    assert_eq!(sanitize_detail(b"  x  y  \n\n"), "  x  y");
}

#[test]
fn sanitize_keeps_only_the_tail() {
    let mut raw = vec![b'a'; DETAIL_MAX_CHARS];
    raw.extend_from_slice(b"TAIL\n\n");
    let detail = sanitize_detail(&raw);
    assert_eq!(detail.len(), DETAIL_MAX_CHARS);
    assert!(detail.ends_with("TAIL"));
    assert!(detail.starts_with('a'));

    let exact = vec![b'z'; DETAIL_MAX_CHARS];
    assert_eq!(sanitize_detail(&exact).len(), DETAIL_MAX_CHARS);

    // 截断点落在多字节字符中间也不出错：每个字节都已经各自换成了 ASCII。
    let mut multibyte = "装".repeat(DETAIL_MAX_CHARS).into_bytes();
    multibyte.push(b'!');
    let detail = sanitize_detail(&multibyte);
    assert_eq!(detail.len(), DETAIL_MAX_CHARS);
    assert!(detail.is_ascii());
    assert!(detail.ends_with("?!"));
}

#[test]
fn escape_json_handles_every_mandatory_escape() {
    assert_eq!(escape_json(""), "");
    assert_eq!(escape_json("plain text"), "plain text");
    assert_eq!(escape_json("\""), "\\\"");
    assert_eq!(escape_json("\\"), "\\\\");
    assert_eq!(escape_json("\\\""), "\\\\\\\"");
    assert_eq!(escape_json("a\nb"), "a\\u000ab");
    assert_eq!(escape_json("\u{0}\u{1f}"), "\\u0000\\u001f");
    // 0x20 及以上、非 ASCII 的原样保留（输出是 UTF-8，JSON 允许）。
    assert_eq!(escape_json(" ~\u{7f}装"), " ~\u{7f}装");
}

#[test]
fn rendered_detail_never_contains_a_raw_line_break_or_quote() {
    let every_byte: Vec<u8> = (0..=u8::MAX).collect();
    let line = Report::with_detail(Outcome::InstallIncomplete, "装到一半", &every_byte).render();
    assert_eq!(line.matches('\n').count(), 1);
    assert!(line.is_ascii());
    let detail_start = line.find("\"detail\":\"").expect("有 detail 字段") + "\"detail\":\"".len();
    let detail = &line[detail_start..line.len() - "\"}\n".len()];
    // 清洗后只剩可打印 ASCII；双引号和反斜杠前面一定带着转义用的反斜杠。
    let mut characters = detail.chars();
    while let Some(character) = characters.next() {
        assert!(character.is_ascii_graphic() || character == ' ');
        assert_ne!(character, '"');
        if character == '\\' {
            let escaped = characters.next().expect("反斜杠后面必有被转义的字符");
            assert!(escaped == '"' || escaped == '\\');
        }
    }
}
