use super::*;
use std::collections::HashMap;

struct Source {
    env: HashMap<String, String>,
    secrets: HashMap<String, String>,
}

impl VarSource for Source {
    fn host_env(&self, name: &str) -> Option<String> {
        self.env.get(name).cloned()
    }
    fn secret(&self, name: &str) -> Option<String> {
        self.secrets.get(name).cloned()
    }
    fn user_home(&self) -> Option<String> {
        None
    }
    fn workspace_folder(&self) -> Option<&Path> {
        None
    }
}

fn source() -> Source {
    Source {
        env: HashMap::new(),
        secrets: HashMap::from([("mcp/gh/GITHUB_TOKEN".to_owned(), "ghp_secret".to_owned())]),
    }
}

#[test]
fn inherited_env_is_allowlisted_and_drops_app_vars() {
    let host = vec![
        ("Path".to_owned(), "C:\\bin".to_owned()),
        ("STABLEDGE_TOKEN".to_owned(), "x".to_owned()),
        ("AWS_SECRET_ACCESS_KEY".to_owned(), "y".to_owned()),
        ("https_proxy".to_owned(), "http://p".to_owned()),
    ];
    let kept: Vec<String> = inherited_env(host.into_iter())
        .into_iter()
        .map(|(k, _)| k)
        .collect();
    assert_eq!(kept, vec!["Path", "https_proxy"]);
}

#[test]
fn inherited_env_adds_the_platform_names_only_on_their_platform() {
    let host = [
        "LANG",
        "XDG_RUNTIME_DIR",
        "DBUS_SESSION_BUS_ADDRESS",
        "LD_PRELOAD",
    ]
    .map(|name| (name.to_owned(), "v".to_owned()));
    let kept: Vec<String> = inherited_env(host.into_iter())
        .into_iter()
        .map(|(k, _)| k)
        .collect();
    let expected: &[&str] = if cfg!(target_os = "linux") {
        &["LANG", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]
    } else {
        &[]
    };
    assert_eq!(kept, expected);
}

#[test]
fn env_file_parsing() {
    let parsed = parse_env_file("# c\nA=1\n B = \"two\" \n\nbad\nC='3'\n=x");
    assert_eq!(
        parsed,
        vec![
            ("A".into(), "1".into()),
            ("B".into(), "two".into()),
            ("C".into(), "3".into())
        ]
    );
}

#[test]
fn cmd_quoting_rejects_unsafe_and_quotes_meta() {
    assert_eq!(cmd_quote("plain").unwrap(), "plain");
    assert_eq!(cmd_quote("a b").unwrap(), "\"a b\"");
    assert_eq!(cmd_quote("a&b").unwrap(), "\"a&b\"");
    assert_eq!(cmd_quote("").unwrap(), "\"\"");
    for bad in ["a\"b", "%PATH%", "!x!", "a\nb"] {
        assert!(cmd_quote(bad).is_err(), "{bad}");
    }
}

#[test]
fn work_dir_is_under_user_root() {
    let dir = default_work_dir(Path::new("/u"), "sid");
    assert_eq!(dir, Path::new("/u").join("mcp").join("work").join("sid"));
}

#[test]
fn plan_resolves_absolute_command_and_masks_secrets() {
    let temp = std::env::temp_dir().join(format!("mcp-launch-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp).unwrap();
    let exe = temp.join(if cfg!(windows) {
        "server.exe"
    } else {
        "server"
    });
    std::fs::write(&exe, b"").unwrap();
    let mut draft = McpServerDraft::named("gh");
    draft.command = Some(exe.to_string_lossy().into_owned());
    draft.args = vec!["--token".into(), "${secret:mcp/gh/GITHUB_TOKEN}".into()];
    draft.env.insert("STABLEDGE_GATEWAY".into(), "leak".into());
    draft.env.insert("LOG_LEVEL".into(), "debug".into());
    let src = source();
    let planned = plan(PlanInput {
        draft: &draft,
        source: &src,
        host_env: vec![("STABLEDGE_X".into(), "1".into())],
        default_cwd: temp.clone(),
    })
    .unwrap();
    assert_eq!(planned.resolved, exe);
    assert_eq!(planned.args[1], "ghp_secret");
    assert!(planned.secrets.iter().any(|s| s.value == "ghp_secret"));
    assert!(planned.env.iter().all(|(k, _)| !k.starts_with("STABLEDGE")));
    assert!(planned
        .env
        .iter()
        .any(|(k, v)| k == "LOG_LEVEL" && v == "debug"));
    assert!(planned.cmd_line.is_none());
    let _ = std::fs::remove_dir_all(&temp);
}

#[cfg(windows)]
#[test]
fn shim_entry_goes_through_cmd() {
    let temp = std::env::temp_dir().join(format!("mcp-shim-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp).unwrap();
    std::fs::write(temp.join("tool.cmd"), b"@echo off").unwrap();
    let mut draft = McpServerDraft::named("t");
    draft.command = Some("tool".into());
    draft.args = vec!["-y".into(), "pkg name".into()];
    let mut src = source();
    src.env.clear();
    let planned = plan(PlanInput {
        draft: &draft,
        source: &src,
        host_env: vec![
            ("PATH".into(), temp.to_string_lossy().into_owned()),
            ("PATHEXT".into(), ".EXE;.CMD".into()),
        ],
        default_cwd: temp.clone(),
    })
    .unwrap();
    let line = planned.cmd_line.unwrap();
    assert!(line.ends_with(" -y \"pkg name\""), "{line}");
    assert!(planned
        .program
        .to_string_lossy()
        .to_lowercase()
        .ends_with("cmd.exe"));
    let _ = std::fs::remove_dir_all(&temp);
}

#[test]
fn missing_command_is_config_error() {
    let mut draft = McpServerDraft::named("x");
    draft.command = Some("definitely-not-a-real-binary-mcp".into());
    let src = source();
    let error = plan(PlanInput {
        draft: &draft,
        source: &src,
        host_env: vec![],
        default_cwd: PathBuf::from("."),
    })
    .unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_CONFIG_INVALID);
}
