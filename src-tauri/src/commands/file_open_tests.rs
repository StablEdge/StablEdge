use super::*;

fn paths_of(argv: &[String], cwd: &Path) -> Vec<String> {
    open_requests(argv, cwd)
        .into_iter()
        .map(|request| request.path)
        .collect()
}

fn request(kind: OpenRequestKind, path: &str) -> OpenRequest {
    OpenRequest {
        kind,
        path: path.to_string(),
    }
}

#[test]
fn picks_existing_plugin_packages_only() {
    let dir = tempfile::tempdir().unwrap();
    let package = dir.path().join("Demo.SEPLUGIN");
    std::fs::write(&package, b"zip").unwrap();
    std::fs::write(dir.path().join("notes.zip"), b"zip").unwrap();
    let argv = vec![
        "StablEdge.exe".to_string(),
        "Demo.SEPLUGIN".to_string(),
        "notes.zip".to_string(),
        "missing.seplugin".to_string(),
        "--flag".to_string(),
    ];
    let requests = open_requests(&argv, dir.path());
    assert_eq!(
        requests,
        vec![request(OpenRequestKind::Plugin, &package.to_string_lossy())]
    );
}

#[test]
fn theme_packages_are_recognised_case_insensitively() {
    let dir = tempfile::tempdir().unwrap();
    let theme = dir.path().join("Night.SDT");
    std::fs::write(&theme, b"zip").unwrap();
    let argv = vec!["StablEdge.exe".to_string(), "Night.SDT".to_string()];
    assert_eq!(
        open_requests(&argv, dir.path()),
        vec![request(OpenRequestKind::Theme, &theme.to_string_lossy())]
    );
}

#[test]
fn mixed_arguments_keep_order_and_kind() {
    let dir = tempfile::tempdir().unwrap();
    let theme = dir.path().join("a.sdt");
    let plugin = dir.path().join("b.seplugin");
    std::fs::write(&theme, b"zip").unwrap();
    std::fs::write(&plugin, b"zip").unwrap();
    let argv = vec![
        "StablEdge.exe".to_string(),
        "a.sdt".to_string(),
        "b.seplugin".to_string(),
        "missing.sdt".to_string(),
    ];
    assert_eq!(
        open_requests(&argv, dir.path()),
        vec![
            request(OpenRequestKind::Theme, &theme.to_string_lossy()),
            request(OpenRequestKind::Plugin, &plugin.to_string_lossy()),
        ]
    );
}

#[test]
fn program_path_is_never_a_package() {
    let dir = tempfile::tempdir().unwrap();
    let exe = dir.path().join("self.seplugin");
    std::fs::write(&exe, b"zip").unwrap();
    let argv = vec![exe.to_string_lossy().into_owned()];
    assert!(open_requests(&argv, dir.path()).is_empty());
}

#[test]
fn take_by_kind_leaves_other_kinds_queued() {
    let mut pending = vec![
        request(OpenRequestKind::Theme, "/a.sdt"),
        request(OpenRequestKind::Plugin, "/b.seplugin"),
        request(OpenRequestKind::Theme, "/c.sdt"),
    ];
    let plugins = take_matching(&mut pending, Some(OpenRequestKind::Plugin));
    assert_eq!(
        plugins,
        vec![request(OpenRequestKind::Plugin, "/b.seplugin")]
    );
    assert_eq!(
        pending,
        vec![
            request(OpenRequestKind::Theme, "/a.sdt"),
            request(OpenRequestKind::Theme, "/c.sdt"),
        ]
    );
    let rest = take_matching(&mut pending, None);
    assert_eq!(rest.len(), 2);
    assert!(pending.is_empty());
}

#[test]
fn queue_dedups_and_drops_the_oldest_beyond_the_cap() {
    let mut pending = Vec::new();
    let first = request(OpenRequestKind::Plugin, "/0.seplugin");
    assert_eq!(
        push_unique(&mut pending, vec![first.clone()]),
        vec![first.clone()]
    );
    assert!(push_unique(&mut pending, vec![first.clone()]).is_empty());

    let more: Vec<OpenRequest> = (1..=MAX_PENDING)
        .map(|i| request(OpenRequestKind::Theme, &format!("/{i}.sdt")))
        .collect();
    let added = push_unique(&mut pending, more);
    assert_eq!(added.len(), MAX_PENDING);
    assert_eq!(pending.len(), MAX_PENDING);
    assert!(!pending.contains(&first));
}

#[test]
fn open_request_serialises_kind_in_camel_case() {
    let value = serde_json::to_value(request(OpenRequestKind::Theme, "/a.sdt")).unwrap();
    assert_eq!(
        value,
        serde_json::json!({ "kind": "theme", "path": "/a.sdt" })
    );
    let kind: OpenRequestKind = serde_json::from_str("\"plugin\"").unwrap();
    assert_eq!(kind, OpenRequestKind::Plugin);
}

fn argv_with(arg: String) -> Vec<String> {
    vec!["stabledge".to_string(), arg]
}

/// 桌面环境按 `%U` 交过来的是链接，空格和中文是编码过的；取出来的要是磁盘上那个路径。
#[test]
fn file_link_with_encoded_name_is_decoded_to_the_real_path() {
    let dir = tempfile::tempdir().unwrap();
    let package = dir.path().join("演示 插件.seplugin");
    std::fs::write(&package, b"zip").unwrap();
    let link = url::Url::from_file_path(&package).unwrap().to_string();
    assert!(link.starts_with("file:///"), "{link}");
    assert!(link.contains("%20") && !link.contains("演示"), "{link}");

    let paths = paths_of(&argv_with(link), Path::new(""));
    assert_eq!(paths, vec![package.to_string_lossy().into_owned()]);
}

#[test]
fn file_link_to_localhost_is_this_machine() {
    let dir = tempfile::tempdir().unwrap();
    let package = dir.path().join("demo.seplugin");
    std::fs::write(&package, b"zip").unwrap();
    let link = url::Url::from_file_path(&package).unwrap().to_string();
    let via_localhost = link.replacen("file:///", "file://localhost/", 1);

    let paths = paths_of(&argv_with(via_localhost), Path::new(""));
    assert_eq!(paths, vec![package.to_string_lossy().into_owned()]);
}

/// 带主机名的链接不去碰（别的机器、网络共享）；别的协议不是文件。
#[test]
fn links_to_other_hosts_or_other_schemes_are_not_packages() {
    assert_eq!(local_path("file://other-host/share/demo.seplugin"), None);
    for arg in [
        "file://other-host/share/demo.seplugin",
        "https://example.com/demo.seplugin",
        "stabledge://open/demo.sdt",
    ] {
        let dir = tempfile::tempdir().unwrap();
        assert!(paths_of(&argv_with(arg.to_string()), dir.path()).is_empty());
    }
}

/// 盘符开头的路径会被解析成「协议名是盘符」的链接，要原样当路径；普通路径也原样。
#[test]
fn plain_paths_are_left_as_they_are() {
    for arg in [
        r"C:\Users\me\demo.seplugin",
        "/home/me/demo.seplugin",
        "demo.sdt",
    ] {
        assert_eq!(local_path(arg), Some(PathBuf::from(arg)));
    }
}
