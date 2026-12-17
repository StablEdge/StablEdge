use super::*;

#[tokio::test]
async fn recursive_list_omits_private_data_components() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(kb.join(".stabledge").join("cache")).unwrap();
    std::fs::write(
        kb.join(".stabledge").join("cache").join("blob.bin"),
        "private",
    )
    .unwrap();
    std::fs::write(kb.join(".sd"), "private").unwrap();
    std::fs::write(kb.join("visible.txt"), "ok").unwrap();
    let guard = make_restricted_guard(user_root, &kb, &conv);

    let entries = guard
        .list_dir(kb.to_str().unwrap(), true, None)
        .await
        .expect("recursive list should succeed for parent directory");
    let paths: Vec<String> = entries.into_iter().map(|entry| entry.path).collect();

    assert!(paths.iter().any(|path| path == "visible.txt"));
    assert!(!paths.iter().any(|path| path == ".sd"));
    assert!(!paths.iter().any(|path| path.starts_with(".stabledge")));
}

#[tokio::test]
async fn full_read_rejects_oversized_file_but_range_stays_bounded() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(&kb).unwrap();
    let target = kb.join("large.txt");
    std::fs::write(&target, b"line1\nline2\n").unwrap();
    std::fs::OpenOptions::new()
        .write(true)
        .open(&target)
        .unwrap()
        .set_len(FILE_READ_MAX_BYTES + 1)
        .unwrap();
    let guard = make_restricted_guard(user_root, &kb, &conv);

    let error = guard
        .read_file_with_encoding(target.to_str().unwrap(), None, None)
        .await
        .expect_err("oversized full read must be rejected");
    assert!(
        matches!(error, SecurityError::Validation(message) if message.contains("FILE_TOO_LARGE"))
    );

    let result = guard
        .read_file_range_with_encoding(
            target.to_str().unwrap(),
            None,
            None,
            FileReadRangeOptions {
                offset: 0,
                limit: Some(1),
                max_bytes: 1024,
                bounded: true,
            },
        )
        .await
        .expect("bounded range should not load the full file");
    assert_eq!(result.content, "line1");
    assert_eq!(result.returned_lines, 1);
    assert!(result.truncated);
    assert_eq!(result.next_offset, Some(1));
}

#[tokio::test]
async fn recursive_list_reports_entry_and_depth_truncation() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(kb.join("nested").join("deeper")).unwrap();
    for index in 0..5 {
        std::fs::write(kb.join(format!("file-{index}.txt")), "x").unwrap();
    }
    std::fs::write(kb.join("nested").join("deeper").join("deep.txt"), "x").unwrap();
    let guard = make_restricted_guard(user_root, &kb, &conv);

    let entry_limited = guard
        .list_dir_bounded(kb.to_str().unwrap(), true, None, 32, 3)
        .await
        .unwrap();
    assert_eq!(entry_limited.entries.len(), 3);
    assert!(entry_limited.truncated);

    let depth_limited = guard
        .list_dir_bounded(kb.to_str().unwrap(), true, None, 0, 100)
        .await
        .unwrap();
    assert!(depth_limited.truncated);
    assert!(!depth_limited
        .entries
        .iter()
        .any(|entry| entry.path.ends_with("deep.txt")));
}

/// 字节写入的两条不变量：内容逐字节落盘（技能自带的 Office 模板、图片走这条），
/// 且路径裁决与文本写入完全共用——不能因为换了通道就多出可写范围。
#[tokio::test]
async fn write_file_bytes_preserves_binary_and_keeps_path_rules() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(&kb).unwrap();
    let guard = make_restricted_guard(user_root, &kb, &conv);

    let target = kb.join("nested").join("template.docx");
    let payload = b"PK\x03\x04\x00\x00\xffbinary";
    let resolved = guard
        .write_file_bytes(target.to_str().unwrap(), payload, None)
        .await
        .expect("write inside allowed root should succeed");
    assert_eq!(std::fs::read(&resolved).unwrap(), payload);

    let outside = tmp.path().parent().unwrap().join("escape.bin");
    let error = guard
        .write_file_bytes(outside.to_str().unwrap(), payload, None)
        .await
        .expect_err("write outside allowed roots must be refused");
    assert!(matches!(error, SecurityError::PathTraversal(_)));
}

/// 云盘下载落盘只走 `validate_write_target`：工作区内放行，越界与 `..` 一律拒绝，且不写任何文件。
#[test]
fn cloud_drive_download_target_rejects_outside_workspace() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(&kb).unwrap();
    let guard = make_restricted_guard(user_root, &kb, &conv);

    let inside = kb.join("downloads").join("report.pdf");
    let resolved = guard
        .validate_write_target(inside.to_str().unwrap(), None)
        .expect("target inside allowed root should pass");
    assert!(resolved.ends_with("report.pdf"));

    let outside = tmp.path().parent().unwrap().join("escape.pdf");
    let error = guard
        .validate_write_target(outside.to_str().unwrap(), None)
        .expect_err("download outside allowed roots must be refused");
    assert!(matches!(error, SecurityError::PathTraversal(_)));

    let dotdot = format!("{}/../../escape.pdf", kb.display());
    assert!(guard.validate_write_target(&dotdot, None).is_err());
    assert!(!outside.exists());
}
