use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::{json, Map, Value};

use super::args::{pick, quoted, tokens, Opts, FLAG_CONFIRM, FLAG_KEY, FLAG_NAME, FLAG_PASSWORD};
use super::composite::{carried_members, member_entry};
use super::im::update_params;
use super::secret::{SecretKey, SecretKind};
use super::ssh::{host_request, parse_target, prompt_kind};
use super::*;
use crate::protocol::projects::{auth, methods, SSH_DEFAULT_PORT};

#[test]
fn tokens_keep_quoted_words_and_empty_strings_together() {
    assert_eq!(
        tokens(r#"rename 2 "My  Project""#),
        ["rename", "2", "My  Project"]
    );
    assert_eq!(tokens(r#"--model """#), ["--model", ""]);
    assert!(tokens("   ").is_empty());
}

#[test]
fn flags_take_the_next_word_unless_bare_or_another_flag() {
    let opts = Opts::parse(r#"delete 3 --confirm "Old name" --password extra"#);
    assert_eq!(opts.words, ["delete", "3", "extra"]);
    assert_eq!(opts.value(FLAG_CONFIRM), Some("Old name"));
    assert!(opts.has(FLAG_PASSWORD));
    let bare = Opts::parse("convert 1 --confirm");
    assert!(bare.has(FLAG_CONFIRM));
    assert_eq!(bare.value(FLAG_CONFIRM), None);
    let chained = Opts::parse("edit 1 --key --name x");
    assert_eq!(chained.value(FLAG_KEY), None);
    assert_eq!(chained.value(FLAG_NAME), Some("x"));
    assert_eq!(Opts::parse("rename 1 New name").rest(2), "New name");
    assert_eq!(
        Opts::parse(" set acct --confirm ").raw,
        "set acct --confirm"
    );
}

#[test]
fn switch_accepts_on_off_only() {
    assert_eq!(Opts::parse("--files on").switch("--files"), Ok(Some(true)));
    assert_eq!(
        Opts::parse("--files off").switch("--files"),
        Ok(Some(false))
    );
    assert_eq!(Opts::parse("x").switch("--files"), Ok(None));
    assert_eq!(Opts::parse("--files maybe").switch("--files"), Err(()));
}

#[test]
fn pick_by_index_name_sigil_or_id() {
    let rows = vec![
        json!({"uuid": "u-1", "name": "alpha"}),
        json!({"uuid": "u-2", "name": "beta"}),
    ];
    let uuid = |token: &str| pick(&rows, token, "uuid").map(|r| r["uuid"].clone());
    assert_eq!(uuid("2"), Some(json!("u-2")));
    assert_eq!(uuid("@alpha"), Some(json!("u-1")));
    assert_eq!(uuid("beta"), Some(json!("u-2")));
    assert_eq!(uuid("u-1"), Some(json!("u-1")));
    assert_eq!(uuid("0"), None);
    assert_eq!(uuid("3"), None);
    assert_eq!(uuid("gamma"), None);
}

#[test]
fn quoted_only_wraps_when_needed() {
    assert_eq!(quoted("name"), "name");
    assert_eq!(quoted("two words"), "\"two words\"");
    assert_eq!(quoted(""), "\"\"");
}

#[test]
fn ssh_target_parses_user_host_and_optional_port() {
    assert_eq!(
        parse_target("dev@build.local:2222"),
        Some(("dev".into(), "build.local".into(), 2222))
    );
    assert_eq!(
        parse_target("dev@build.local"),
        Some(("dev".into(), "build.local".into(), SSH_DEFAULT_PORT))
    );
    assert_eq!(parse_target("build.local"), None);
    assert_eq!(parse_target("@build.local"), None);
}

#[test]
fn new_host_defaults_to_password_and_key_switches_method() {
    let opts = Opts::parse("add box dev@h");
    let request = host_request(&json!({}), &opts, Some("box"), Some("dev@h")).expect("complete");
    assert_eq!(request["auth_method"], json!(auth::PASSWORD));
    assert_eq!(request["port"], json!(SSH_DEFAULT_PORT));
    assert!(!request.contains_key("secret"));
    let keyed = Opts::parse("add box dev@h --key /k/id");
    let request = host_request(&json!({}), &keyed, Some("box"), Some("dev@h")).expect("complete");
    assert_eq!(request["auth_method"], json!(auth::KEY));
    assert_eq!(request["private_key_path"], json!("/k/id"));
    assert!(host_request(&json!({}), &opts, Some("box"), None).is_none());
}

#[test]
fn editing_a_host_keeps_what_was_not_given() {
    let saved = json!({
        "id": "p1", "name": "box", "host": "h", "port": 2200, "username": "dev",
        "auth_method": "key", "private_key_path": "/k", "has_secret": true,
    });
    let rename = Opts::parse("edit 1 --name box2");
    let request = host_request(&saved, &rename, Some("box2"), None).expect("complete");
    assert_eq!(request["id"], json!("p1"));
    assert_eq!(request["name"], json!("box2"));
    assert_eq!(request["port"], json!(2200));
    assert_eq!(request["auth_method"], json!("key"));
    assert!(!request.contains_key("has_secret"));
    let password = Opts::parse("edit 1 --password");
    let request = host_request(&saved, &password, None, None).expect("complete");
    assert_eq!(request["auth_method"], json!(auth::PASSWORD));
    assert!(!request.contains_key("private_key_path"));
}

#[test]
fn im_update_only_sends_given_fields_and_clears_with_empty() {
    let patch = update_params(&Opts::parse(
        r#"set a --model "" --files on --approval manual"#,
    ))
    .expect("valid");
    assert_eq!(patch["model_key"], Value::Null);
    assert_eq!(patch["allow_send_files"], json!(true));
    assert_eq!(patch["peer_approval"], json!("manual"));
    assert!(!patch.contains_key("permission"));
    assert!(!patch.contains_key("confirm"));
    let full = update_params(&Opts::parse("set a --permission full --confirm")).expect("valid");
    assert_eq!(full["permission"], json!("full"));
    assert_eq!(full["confirm"], json!(true));
    assert_eq!(
        update_params(&Opts::parse("set a --permission root")),
        Err("--permission")
    );
    assert_eq!(
        update_params(&Opts::parse("set a --approval x")),
        Err("--approval")
    );
}

#[test]
fn replacing_members_carries_alias_and_role() {
    let current = vec![json!({
        "workspace_uuid": "w1", "name": "api", "role_description": "backend",
    })];
    let members = carried_members(&current, &["w2".to_owned(), "w1".to_owned()]);
    assert_eq!(members[0], json!({"workspace_uuid": "w2"}));
    assert_eq!(
        members[1],
        json!({"workspace_uuid": "w1", "name": "api", "role": "backend"})
    );
    assert_eq!(member_entry("w3", "", ""), json!({"workspace_uuid": "w3"}));
}

#[test]
fn wire_names_match_the_host() {
    assert_eq!(methods::THREADS_SEARCH, "threads.search");
    assert_eq!(methods::THREADS_PURGE, "threads.purge");
    assert_eq!(methods::WORKSPACES_DELETE, "workspaces.delete");
    assert_eq!(methods::REMOTE_HOSTS_TRUST, "remote.hosts.trust");
    assert_eq!(
        [
            capabilities::SEARCH,
            capabilities::ARCHIVE,
            capabilities::MANAGE,
            capabilities::RELOCATE,
            capabilities::REMOTE,
        ],
        [
            "threads.search",
            "threads.archive",
            "workspaces.manage",
            "workspaces.relocate",
            "remote.hosts",
        ]
    );
    assert_eq!(control::CAPABILITY, "channel.control");
}

#[test]
fn commands_follow_the_host_capabilities() {
    let host =
        HostInfo::parse(&json!({"host": {"capabilities": ["threads.search", "remote.hosts"]}}));
    publish_available(&host);
    assert_eq!(command_visible(SEARCH_COMMAND), Some(true));
    assert_eq!(command_visible(SSH_COMMAND), Some(true));
    assert_eq!(command_visible(PROJECT_COMMAND), Some(false));
    assert_eq!(command_visible(ARCHIVED_COMMAND), Some(false));
    assert_eq!(command_visible(IM_COMMAND), Some(false));
    assert_eq!(command_visible("threads"), None);
}

#[test]
fn ssh_prompts_for_a_password_on_add_and_only_when_asked_on_edit() {
    let add = Opts::parse("add box dev@h");
    let request = host_request(&json!({}), &add, Some("box"), Some("dev@h")).expect("complete");
    assert_eq!(
        prompt_kind(&request, &add, true),
        Some(SecretKind::SshPassword)
    );
    let saved = json!({"id": "p1", "name": "box", "host": "h", "username": "dev", "auth_method": "password"});
    let rename = Opts::parse("edit 1 --name box2");
    let request = host_request(&saved, &rename, Some("box2"), None).expect("complete");
    assert_eq!(prompt_kind(&request, &rename, false), None);
    let password = Opts::parse("edit 1 --password");
    assert_eq!(
        prompt_kind(&request, &password, false),
        Some(SecretKind::SshPassword)
    );
    let keyed = Opts::parse("add box dev@h --key /k/id");
    let request = host_request(&json!({}), &keyed, Some("box"), Some("dev@h")).expect("complete");
    assert_eq!(prompt_kind(&request, &keyed, true), None);
    let phrase = Opts::parse("add box dev@h --key /k/id --passphrase");
    assert_eq!(
        prompt_kind(&request, &phrase, true),
        Some(SecretKind::SshPassphrase)
    );
}

fn key(code: KeyCode) -> KeyEvent {
    KeyEvent::new(code, KeyModifiers::NONE)
}

fn typed(prompt: &mut SecretPrompt, text: &str) {
    for c in text.chars() {
        assert_eq!(prompt.key(&key(KeyCode::Char(c))), SecretKey::Keep);
    }
}

#[test]
fn secret_prompt_masks_and_moves_the_secret_into_the_request() {
    let mut base = Map::new();
    base.insert("id".into(), json!("p1"));
    let mut prompt = SecretPrompt::new(
        SecretKind::SshPassword,
        "box".into(),
        methods::REMOTE_HOSTS_UPSERT,
        base,
        "secret",
    );
    typed(&mut prompt, "s3cr");
    prompt.paste(" et\n");
    assert_eq!(prompt.masked(), "\u{2022}".repeat(6));
    assert!(!prompt.prompt_text().contains("s3cret"));
    assert_eq!(prompt.key(&key(KeyCode::Backspace)), SecretKey::Keep);
    assert_eq!(prompt.key(&key(KeyCode::Enter)), SecretKey::Submit);
    let (method, request) = prompt.into_request();
    assert_eq!(method, methods::REMOTE_HOSTS_UPSERT);
    assert_eq!(request["secret"], json!("s3cre"));
    assert_eq!(request["id"], json!("p1"));
}

#[test]
fn empty_secret_is_left_out_for_ssh_and_refused_for_im_accounts() {
    let ssh = SecretPrompt::new(
        SecretKind::SshPassword,
        "box".into(),
        methods::REMOTE_HOSTS_UPSERT,
        Map::new(),
        "secret",
    );
    let (_, request) = ssh.into_request();
    assert!(!request.contains_key("secret"));
    let mut im = SecretPrompt::new(
        SecretKind::ImAccount,
        "acct".into(),
        crate::protocol::connect::control::ACCOUNT_SET_SECRET,
        Map::new(),
        "secret",
    );
    assert!(!im.allow_empty());
    assert_eq!(im.key(&key(KeyCode::Enter)), SecretKey::Keep);
    assert_eq!(im.key(&key(KeyCode::Esc)), SecretKey::Cancel);
}
