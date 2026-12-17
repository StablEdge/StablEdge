use super::activation_token::{
    decode_fresh, encode, file_name, pick_token, startup_timestamp, TOKEN_ENV_VARS,
    TOKEN_MAX_AGE_MS,
};
use super::dispatch::plugin_forwards_link;
use super::*;

const PROGRAM: &str = "stabledge";
const TAURI_CONF: &str = include_str!("../../tauri.conf.json");

fn argv(args: &[&str]) -> Vec<String> {
    std::iter::once(PROGRAM)
        .chain(args.iter().copied())
        .map(str::to_owned)
        .collect()
}

/// 本机上一个真实的绝对路径（Windows 上带盘符），文件不必存在。
fn absolute(dir: &Path, name: &str) -> PathBuf {
    let path = dir.join(name);
    assert!(path.is_absolute(), "{}", path.display());
    path
}

#[test]
fn app_link_scheme_matches_the_deep_link_config() {
    let conf: serde_json::Value = serde_json::from_str(TAURI_CONF).expect("tauri.conf.json");
    let schemes = conf["plugins"]["deep-link"]["desktop"]["schemes"]
        .as_array()
        .expect("deep-link schemes");
    assert!(schemes.iter().any(|s| s.as_str() == Some(APP_LINK_SCHEME)));
}

#[test]
fn app_links_are_links_whatever_they_carry() {
    let cwd = tempfile::tempdir().unwrap();
    for arg in [
        "stabledge://oauth/callback?code=abc&state=xyz",
        "stabledge://open/demo.seplugin",
        "STABLEDGE://Upper",
    ] {
        match classify(arg, cwd.path()) {
            LaunchArg::AppLink(link) => assert_eq!(link.scheme(), APP_LINK_SCHEME),
            other => panic!("{arg}: {other:?}"),
        }
    }
}

/// GNOME 的 `xdg-open` / `gio open` / 文件管理器双击：绝对路径原样，空格和中文是原字节。
#[test]
fn absolute_paths_with_spaces_and_chinese_are_kept_as_given() {
    let dir = tempfile::tempdir().unwrap();
    let path = absolute(dir.path(), "演示 插件 v2.seplugin");
    let arg = path.to_string_lossy().into_owned();
    assert_eq!(classify(&arg, Path::new("")), LaunchArg::File(path));
}

/// 别的桌面环境按 `%U` 给 `file://` 链接，百分号编码要解开，`localhost` 算本机。
#[test]
fn file_links_are_decoded_to_local_paths() {
    let dir = tempfile::tempdir().unwrap();
    let path = absolute(dir.path(), "演示 插件.seplugin");
    let link = url::Url::from_file_path(&path).unwrap().to_string();
    assert!(link.contains("%20"), "{link}");
    let via_localhost = link.replacen("file:///", "file://localhost/", 1);
    for arg in [link, via_localhost] {
        assert_eq!(
            classify(&arg, Path::new("")),
            LaunchArg::File(path.clone()),
            "{arg}"
        );
    }
}

#[test]
fn relative_paths_resolve_against_the_launching_process_cwd() {
    let cwd = tempfile::tempdir().unwrap();
    let expected = cwd.path().join("sub").join("demo.seplugin");
    let plain = Path::new("sub").join("demo.seplugin");
    let dotted = Path::new(".").join("sub").join(".").join("demo.seplugin");
    for rel in [plain, dotted] {
        let arg = rel.to_string_lossy().into_owned();
        assert_eq!(
            classify(&arg, cwd.path()),
            LaunchArg::File(expected.clone()),
            "{arg}"
        );
    }
}

#[test]
fn relative_paths_without_a_cwd_are_ignored() {
    assert_eq!(
        classify("demo.seplugin", Path::new("")),
        LaunchArg::Ignored(IgnoreReason::RelativeWithoutCwd)
    );
}

#[test]
fn flags_other_schemes_remote_files_and_blanks_are_ignored() {
    let cwd = tempfile::tempdir().unwrap();
    for (arg, reason) in [
        ("--autostart", IgnoreReason::Flag),
        ("-v", IgnoreReason::Flag),
        ("https://example.com/demo.seplugin", IgnoreReason::OtherScheme),
        ("mailto:someone", IgnoreReason::OtherScheme),
        (
            "file://other-host/share/demo.seplugin",
            IgnoreReason::NotLocalFile,
        ),
        ("", IgnoreReason::Empty),
        ("   ", IgnoreReason::Empty),
    ] {
        assert_eq!(
            classify(arg, cwd.path()),
            LaunchArg::Ignored(reason),
            "{arg:?}"
        );
    }
}

/// 盘符开头的 Windows 路径被 `url` 解析成单字母协议名，仍要当路径。
#[test]
fn drive_letter_paths_are_paths_not_links() {
    let cwd = tempfile::tempdir().unwrap();
    assert!(matches!(
        classify(r"C:\Users\me\demo.seplugin", cwd.path()),
        LaunchArg::File(_)
    ));
}

/// 不存在的路径照样分成文件：在不在由收文件的一方判断（`commands::file_open` 记日志后忽略）。
#[test]
fn missing_files_are_still_classified_as_files() {
    let dir = tempfile::tempdir().unwrap();
    let path = absolute(dir.path(), "missing.seplugin");
    assert!(!path.exists());
    let arg = path.to_string_lossy().into_owned();
    assert_eq!(classify(&arg, Path::new("")), LaunchArg::File(path));
}

/// 文件管理器全选回车：一个进程带多个参数，全部保留、按原顺序、去掉重复。
#[test]
fn many_arguments_in_one_launch_are_all_kept_once_in_order() {
    let dir = tempfile::tempdir().unwrap();
    let a = absolute(dir.path(), "a.seplugin");
    let b = absolute(dir.path(), "b 二.seplugin");
    let a_link = url::Url::from_file_path(&a).unwrap().to_string();
    let a_arg = a.to_string_lossy().into_owned();
    let b_arg = b.to_string_lossy().into_owned();
    let link = "stabledge://oauth/callback?code=1";
    let requests = split(
        &argv(&[
            a_arg.as_str(),
            "--flag",
            b_arg.as_str(),
            a_link.as_str(),
            link,
            link,
            "./a.seplugin",
        ]),
        dir.path(),
    );
    assert_eq!(requests.files, vec![a, b]);
    assert_eq!(requests.links.len(), 1);
    assert_eq!(requests.links[0].as_str(), link);
    assert_eq!(
        requests.ignored,
        vec![("--flag".to_owned(), IgnoreReason::Flag)]
    );
}

#[test]
fn the_program_itself_is_never_an_argument() {
    let requests = split(&argv(&[]), Path::new("/"));
    assert_eq!(requests, LaunchRequests::default());
    assert_eq!(split(&[], Path::new("/")), LaunchRequests::default());
}

/// `gio open a b`：两个进程各带一个参数，先后不定；各自分类，合起来不丢、不重。
#[test]
fn one_argument_per_launch_adds_up_to_the_same_files() {
    let dir = tempfile::tempdir().unwrap();
    let a = absolute(dir.path(), "a.seplugin").to_string_lossy().into_owned();
    let b = absolute(dir.path(), "b.seplugin").to_string_lossy().into_owned();
    let together = split(&argv(&[a.as_str(), b.as_str()]), dir.path()).files;
    assert_eq!(together.len(), 2);
    for order in [[a.as_str(), b.as_str()], [b.as_str(), a.as_str()]] {
        let mut seen: Vec<PathBuf> = Vec::new();
        for arg in order {
            for file in split(&argv(&[arg]), dir.path()).files {
                if !seen.contains(&file) {
                    seen.push(file);
                }
            }
        }
        seen.sort();
        let mut expected = together.clone();
        expected.sort();
        assert_eq!(seen, expected);
    }
}

/// deep-link 插件只认「程序名 + 恰好一个链接」，这种已由它交出去（Linux 上别的形状由我们补交；
/// 交不交由平台常量决定，这里只核对形状判断本身）。
#[test]
fn only_a_lone_app_link_is_already_forwarded_by_the_plugin() {
    assert!(plugin_forwards_link(&argv(&["stabledge://x"])));
    assert!(!plugin_forwards_link(&argv(&["stabledge://x", "stabledge://y"])));
    assert!(!plugin_forwards_link(&argv(&["/home/me/a.seplugin"])));
    assert!(!plugin_forwards_link(&argv(&["https://example.com"])));
    assert!(!plugin_forwards_link(&argv(&[])));
}

#[test]
fn activation_token_prefers_wayland_and_skips_blank_values() {
    let env = |wayland: Option<&str>, x11: Option<&str>| {
        let wayland = wayland.map(str::to_owned);
        let x11 = x11.map(str::to_owned);
        move |name: &str| match name {
            n if n == TOKEN_ENV_VARS[0] => wayland.clone(),
            n if n == TOKEN_ENV_VARS[1] => x11.clone(),
            _ => None,
        }
    };
    assert_eq!(pick_token(env(Some("w"), Some("x"))), Some("w".to_owned()));
    assert_eq!(pick_token(env(Some("  "), Some("x"))), Some("x".to_owned()));
    assert_eq!(pick_token(env(Some("a\nb"), None)), None);
    assert_eq!(pick_token(env(None, None)), None);
}

#[test]
fn activation_token_record_round_trips_only_when_fresh_and_foreign() {
    let now = 1_000_000;
    let record = encode(42, now, "token-1");
    assert_eq!(decode_fresh(&record, 7, now + 100), Some("token-1".to_owned()));
    // 第一个实例自己冷启动时写的那份不用。
    assert_eq!(decode_fresh(&record, 42, now + 100), None);
    // 太旧、时间倒流太多都不用。
    assert_eq!(decode_fresh(&record, 7, now + TOKEN_MAX_AGE_MS + 1), None);
    assert_eq!(decode_fresh(&record, 7, now - TOKEN_MAX_AGE_MS - 1), None);
    // 格式不对不用。
    for broken in ["", "v1\n42\n", "v0\n42\n1000000\ntoken\n", "v1\nx\n1000000\ntoken\n"] {
        assert_eq!(decode_fresh(broken, 7, now), None, "{broken:?}");
    }
}

#[test]
fn activation_token_file_name_follows_the_program_name() {
    assert_eq!(file_name("stabledge-desktop"), "stabledge-desktop.activation-token");
    assert_eq!(file_name("stabledge internal/x"), "stabledge_internal_x.activation-token");
    assert_eq!(file_name(""), "stabledge-desktop.activation-token");
}

#[test]
fn x11_startup_id_carries_its_timestamp() {
    assert_eq!(startup_timestamp("gnome-shell-1-host-app-0_TIME123456"), Some(123456));
    assert_eq!(startup_timestamp("no-time-here"), None);
    assert_eq!(startup_timestamp("x_TIME"), None);
    assert_eq!(startup_timestamp("x_TIME12ab"), None);
}
