use super::*;
use serde::Deserialize;

const VECTORS_JSON: &str = include_str!("identity_rules_vectors.json");

#[derive(Deserialize)]
struct Vectors {
    cases: Vec<Case>,
    mcp_tool_cases: Vec<McpToolCase>,
}

#[derive(Deserialize)]
struct McpToolCase {
    entry: String,
    tool: String,
    verdict: String,
    #[serde(default)]
    note: Option<String>,
}

#[derive(Deserialize)]
struct Case {
    command: String,
    verdict: String,
    #[serde(default)]
    note: Option<String>,
}

fn vectors_file() -> Vectors {
    serde_json::from_str::<Vectors>(VECTORS_JSON).expect("identity_rules_vectors.json 可解析")
}

fn vectors() -> Vec<Case> {
    vectors_file().cases
}

#[test]
fn rules_json_parses_and_every_entry_has_a_matcher() {
    let entries = &rules().entries;
    assert!(entries.len() >= 4);
    for entry in entries {
        assert!(entry.identity_bearing, "{}", entry.id);
        match entry.kind.as_str() {
            KIND_CLI => assert!(
                !entry.programs.is_empty() || !entry.packages.is_empty(),
                "{}",
                entry.id
            ),
            KIND_REMOTE_MCP => assert!(!entry.url_prefixes.is_empty(), "{}", entry.id),
            other => panic!("unknown kind {other}"),
        }
        let named = |rules: &[ToolRule], tool: &str| {
            rules
                .iter()
                .any(|rule| rule.tool.eq_ignore_ascii_case(tool))
        };
        for rule in entry.write_tools.iter().chain(&entry.denied_tools) {
            assert_eq!(entry.kind, KIND_REMOTE_MCP, "{}: 仅远程 MCP", entry.id);
            assert!(!rule.tool.trim().is_empty(), "{}: 空工具名", entry.id);
            let both =
                named(&entry.write_tools, &rule.tool) && named(&entry.denied_tools, &rule.tool);
            assert!(!both, "{}: {} 同时在写和禁用里", entry.id, rule.tool);
        }
        for rule in entry.denied.iter().chain(&entry.write) {
            assert!(
                !rule.prefix.is_empty() || !rule.with_flags.is_empty() || rule.http_api.is_some(),
                "{}: 空规则",
                entry.id
            );
        }
    }
}

#[test]
fn shared_vectors_hold() {
    let cases = vectors();
    assert!(cases.len() >= 60);
    let failures: Vec<String> = cases
        .iter()
        .filter(|case| classify(&case.command).as_str() != case.verdict)
        .map(|case| {
            format!(
                "{} => {} (want {}; {})",
                case.command,
                classify(&case.command).as_str(),
                case.verdict,
                case.note.as_deref().unwrap_or_default()
            )
        })
        .collect();
    assert!(failures.is_empty(), "{failures:#?}");
}

#[test]
fn shared_mcp_tool_vectors_hold() {
    let cases = vectors_file().mcp_tool_cases;
    assert!(!cases.is_empty());
    let failures: Vec<String> = cases
        .iter()
        .filter(|case| mcp_tool_verdict(&case.entry, &case.tool).as_str() != case.verdict)
        .map(|case| {
            format!(
                "{}:{} => {} (want {}; {})",
                case.entry,
                case.tool,
                mcp_tool_verdict(&case.entry, &case.tool).as_str(),
                case.verdict,
                case.note.as_deref().unwrap_or_default()
            )
        })
        .collect();
    assert!(failures.is_empty(), "{failures:#?}");
}

#[test]
fn judge_argv_uses_the_same_rules_as_the_gate() {
    let cases: [(&str, &[&str], Verdict); 7] = [
        ("glab", &["auth", "logout"], Verdict::Denied),
        (
            "glab",
            &["auth", "login", "--insecure-storage=true"],
            Verdict::Denied,
        ),
        ("glab", &["auth", "login"], Verdict::Write),
        ("glab", &["auth", "status"], Verdict::Read),
        ("lark-cli", &["task", "+list", "-y"], Verdict::Denied),
        ("linear-mcp", &["auth", "logout"], Verdict::None),
        ("nope", &["auth", "logout"], Verdict::None),
    ];
    for (id, args, want) in cases {
        let argv: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
        assert_eq!(judge_argv(id, &argv), want, "{id} {args:?}");
    }
}

#[test]
fn glab_api_parameter_matrix() {
    let read = [
        "glab api projects/1/issues",
        "glab api -X GET projects/1/issues",
        "glab api -X get projects/1/issues",
        "glab api --method GET projects/1/issues",
        "glab api --method=GET projects/1/issues",
        "glab api -XGET projects/1/issues",
        "glab api graphql",
    ];
    let write = [
        "glab api -X POST projects/1/issues",
        "glab api -X PUT projects/1/issues/2",
        "glab api -X PATCH projects/1/issues/2",
        "glab api -X DELETE projects/1/issues/2",
        "glab api --method POST projects/1/issues",
        "glab api --method=DELETE projects/1/issues/2",
        "glab api -XPOST projects/1/issues",
        "glab api projects/1/issues -X",
        "glab api projects/1/issues -X --paginate",
        "glab api projects/1/issues/2 -f state_event=close",
        "glab api projects/1/issues/2 -F state_event=close",
        "glab api projects/1/issues/2 -fstate_event=close",
        "glab api projects/1/issues/2 --field state_event=close",
        "glab api projects/1/issues/2 --raw-field body=hi",
        "glab api projects/1/issues/2 --raw-field=body=hi",
        "glab api projects/1/issues/2/notes --input body.json",
        "glab api projects/1/issues/2/notes --input -",
        "glab api -X GET projects/1/issues -f scope=all",
        "glab api graphql -f query='{ currentUser { username } }'",
        "glab api graphql --input q.graphql",
        "glab api graphql \"mutation { createNote }\"",
        "glab api --hostname gitlab.example.com projects/1/issues",
        "glab api --hostname=gitlab.example.com projects/1/issues",
        "GITLAB_TOKEN=x glab api projects/1/issues",
    ];
    for command in read {
        assert_eq!(classify(command), Verdict::Read, "{command}");
    }
    for command in write {
        assert_eq!(classify(command), Verdict::Write, "{command}");
    }
}

#[test]
fn glab_denied_subcommands() {
    for command in [
        "glab auth logout",
        "glab config set editor vim",
        "glab auth login --insecure-storage",
        "glab auth login --hostname h --insecure-storage",
    ] {
        assert_eq!(classify(command), Verdict::Denied, "{command}");
    }
    assert_eq!(classify("glab auth login"), Verdict::Write);
    assert_eq!(classify("glab auth status"), Verdict::Read);
}

#[test]
fn verdict_takes_the_worst_segment() {
    assert_eq!(
        classify("glab issue list; glab auth logout"),
        Verdict::Denied
    );
    assert_eq!(
        classify("lark-cli auth status && lark-cli im +send"),
        Verdict::Write
    );
    assert_eq!(classify("git status && dir"), Verdict::None);
}

#[test]
fn programs_are_normalized() {
    assert_eq!(normalize_program("C:\\Tools\\GLAB.EXE"), "glab");
    assert_eq!(normalize_program("/usr/local/bin/lark-cli"), "lark-cli");
    assert_eq!(normalize_program("dws.cmd"), "dws");
    assert_eq!(normalize_program("lark-cli.ps1"), "lark-cli");
}

#[test]
fn registered_entries_and_aliases_resolve_to_rules() {
    assert_eq!(entry_of_registered("glab", None, None), Some("glab"));
    assert_eq!(
        entry_of_registered("feishu", None, Some("@larksuite/cli@1.0.100")),
        Some("lark-cli")
    );
    assert_eq!(
        entry_of_registered("dt", Some("C:\\bin\\dws.exe"), None),
        Some("dws")
    );
    assert_eq!(
        entry_of_registered("rg", Some("C:\\bin\\rg.exe"), None),
        None
    );

    let aliases = vec![Alias {
        name: "feishu".into(),
        entry_id: "lark-cli".into(),
    }];
    assert_eq!(classify("feishu im +send --text hi"), Verdict::None);
    assert_eq!(
        classify_with("feishu im +send --text hi", &aliases),
        Verdict::Write
    );
    assert_eq!(
        classify_with("feishu auth logout", &aliases),
        Verdict::Denied
    );
    assert_eq!(
        classify_with("FEISHU.cmd auth status", &aliases),
        Verdict::Read
    );
}

#[test]
fn raw_split_fallback_counts_as_write() {
    // 结构化切词没认出（程序名粘在别的标点上），按标点硬切能认出：按写。
    assert_eq!(classify("x=$(glab,issue)"), Verdict::Write);
    assert_eq!(classify("echo {lark-cli}"), Verdict::Read);
}

#[test]
fn remote_mcp_matches_url_prefixes_only() {
    assert!(mcp_identity_bearing(
        Some("https://mcp.linear.app/mcp"),
        &[]
    ));
    assert!(mcp_identity_bearing(Some("HTTPS://MCP.LINEAR.APP"), &[]));
    assert!(mcp_identity_bearing(
        None,
        &[
            "-y".into(),
            "mcp-remote".into(),
            "https://mcp.linear.app/sse".into()
        ]
    ));
    assert!(!mcp_identity_bearing(
        Some("https://mcp.linear.app.evil.example/mcp"),
        &[]
    ));
    assert!(!mcp_identity_bearing(
        Some("https://mcp.example.com/mcp"),
        &[]
    ));
    assert!(!mcp_identity_bearing(None, &[]));
}
