//! MCP 搜索环境的三处一致性（启动计划 / 确认卡 / 启动指纹）与指纹变化后的重新确认路径。

use super::*;
use crate::mcp::catalog::tests::conn;
use crate::mcp::client::launch::fingerprint_with;
use crate::mcp::client::search_path::tests::{fake_bundled_npx, write_npx, TEST_PATHEXT};
use crate::mcp::codes::LOCAL_MCP_CONFIG_INVALID;
use crate::mcp::config::fingerprint::{launch_fingerprint, ExecutableStamp};
use crate::mcp::constants_launch::{ENV_PATH, ENV_PATHEXT};
use crate::mcp::constants_text::{SOURCE_MANUAL, VAR_OPEN};
use crate::mcp::service_view::{summary, trust_card, RuntimeStates};
use crate::mcp::types::{McpServerDraft, McpServerStatus};
use rusqlite::params;
use tempfile::{tempdir, TempDir};

const SERVER_ID: &str = "srv-npx";
const RULE_ID: &str = "rule-npx";
const NPX: &str = "npx";
const NPX_ARGS: &[&str] = &["-y", "@modelcontextprotocol/server-filesystem@1.0.0"];
const HOST_PATH_KEY: &str = "Path";
const TRUSTED_AT_MS: i64 = 1;
const REFRESHED_AT_MS: i64 = 2;

/// 不展开任何变量的插值来源（测试命令和参数都不含 `${…}`）。
struct NoVars;

impl VarSource for NoVars {
    fn host_env(&self, _: &str) -> Option<String> {
        None
    }
    fn secret(&self, _: &str) -> Option<String> {
        None
    }
    fn user_home(&self) -> Option<String> {
        None
    }
    fn workspace_folder(&self) -> Option<&Path> {
        None
    }
}

/// 伪造的资源目录（含内置 npx）、宿主 PATH 目录、账号目录。
struct Machine {
    resource: TempDir,
    host: TempDir,
    user: TempDir,
}

impl Machine {
    fn new() -> Self {
        let machine = Self {
            resource: tempdir().unwrap(),
            host: tempdir().unwrap(),
            user: tempdir().unwrap(),
        };
        fake_bundled_npx(machine.resource.path());
        machine
    }

    fn host_path(&self) -> String {
        self.host.path().to_string_lossy().into_owned()
    }

    /// 升级前：只有宿主 PATH。
    fn host_only(&self) -> SearchPath {
        let pathext = Some(TEST_PATHEXT.to_owned());
        SearchPath::compose(None, self.user.path(), Some(self.host_path()), pathext)
    }

    /// 升级后：宿主 PATH + 随包运行时。
    fn with_bundled(&self) -> SearchPath {
        let pathext = Some(TEST_PATHEXT.to_owned());
        let host = Some(self.host_path());
        SearchPath::compose(Some(self.resource.path()), self.user.path(), host, pathext)
    }

    fn host_env(&self) -> Vec<(String, String)> {
        vec![
            (HOST_PATH_KEY.to_owned(), self.host_path()),
            (ENV_PATHEXT.to_owned(), TEST_PATHEXT.to_owned()),
        ]
    }
}

fn npx_record(fingerprint: Option<String>) -> McpServerRecord {
    let mut draft = McpServerDraft::named("fs");
    draft.command = Some(NPX.into());
    draft.args = NPX_ARGS.iter().map(|arg| (*arg).to_owned()).collect();
    McpServerRecord {
        id: SERVER_ID.into(),
        draft,
        enabled: true,
        source: SOURCE_MANUAL.into(),
        launch_fingerprint: fingerprint,
        protocol_hint: None,
        server_info: None,
        created_at_ms: TRUSTED_AT_MS,
        updated_at_ms: TRUSTED_AT_MS,
    }
}

fn plan_with(
    machine: &Machine,
    record: &McpServerRecord,
    search: &SearchPath,
) -> McpResult<launch::LaunchPlan> {
    launch::plan(PlanInput {
        draft: &record.draft,
        source: &NoVars,
        host_env: search.child_env(machine.host_env().into_iter()),
        default_cwd: machine.host.path().to_path_buf(),
    })
}

/// 已启用、已按 `fingerprint` 信任，并带一条「始终允许」规则。
fn trusted_db(fingerprint: &str) -> (Connection, McpServerRecord) {
    let mut db = conn();
    let record = npx_record(Some(fingerprint.to_owned()));
    store::insert(&db, &record).unwrap();
    trust::trust(&mut db, SERVER_ID, fingerprint, None, TRUSTED_AT_MS).unwrap();
    db.execute(
        "INSERT INTO mcp_approval_rule (id, server_id, pattern, kind, paused, created_at_ms)
         VALUES (?1, ?2, 'mcp__fs__read', 'allow', 0, 0)",
        params![RULE_ID, SERVER_ID],
    )
    .unwrap();
    (db, record)
}

fn rule_paused(db: &Connection) -> bool {
    db.query_row(
        "SELECT paused FROM mcp_approval_rule WHERE id = ?1",
        params![RULE_ID],
        |row| row.get::<_, i64>(0),
    )
    .unwrap()
        != 0
}

#[test]
fn bundled_npx_is_used_consistently_by_plan_card_and_fingerprint() {
    let machine = Machine::new();
    let search = machine.with_bundled();
    let bundled = search.resolve(NPX).expect("bundled npx");
    assert!(bundled.starts_with(machine.resource.path()));
    let record = npx_record(None);

    let planned = plan_with(&machine, &record, &search).unwrap();
    assert_eq!(planned.resolved, bundled);
    let child_path = planned
        .env
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(ENV_PATH));
    assert_eq!(child_path.map(|(_, value)| value), search.path.as_ref());

    let card = trust_card(&record, &search);
    assert_eq!(
        card.resolved_command,
        Some(bundled.to_string_lossy().into_owned())
    );
    let fingerprint = fingerprint_for(&record.draft, &search);
    assert_eq!(card.fingerprint.as_deref(), Some(fingerprint.as_str()));
    let stamp = ExecutableStamp::of(&bundled);
    assert_eq!(fingerprint, launch_fingerprint(&record.draft, Some(&stamp)));
}

/// 确认卡只解析一次命令：传入解析结果的 `fingerprint_with` 与 `fingerprint_for` 逐字节一致，
/// 解析得到 / 解析不到 / 没配命令 / 命令含变量四种情形都覆盖。
#[test]
fn fingerprint_with_matches_fingerprint_for_and_trust_card() {
    let machine = Machine::new();
    let mut no_command = npx_record(None);
    no_command.draft.command = None;
    let mut with_var = npx_record(None);
    with_var.draft.command = Some(format!("{VAR_OPEN}env:NPX}}"));
    for search in [machine.with_bundled(), machine.host_only()] {
        for record in [npx_record(None), no_command.clone(), with_var.clone()] {
            let expected = fingerprint_for(&record.draft, &search);
            let resolved = record
                .draft
                .command
                .as_deref()
                .filter(|cmd| !cmd.contains(VAR_OPEN))
                .and_then(|cmd| search.resolve(cmd));
            assert_eq!(
                fingerprint_with(&record.draft, resolved.as_deref()),
                expected
            );
            let card = trust_card(&record, &search);
            assert_eq!(card.fingerprint.as_deref(), Some(expected.as_str()));
        }
    }
    // 解析到的可执行文件确实计入指纹：上面的一致不是「都没算可执行文件」的巧合。
    let record = npx_record(None);
    assert_ne!(
        fingerprint_with(&record.draft, None),
        fingerprint_for(&record.draft, &machine.with_bundled())
    );
}

#[test]
fn host_only_path_still_reports_missing_npx() {
    let machine = Machine::new();
    let record = npx_record(None);
    let error = plan_with(&machine, &record, &machine.host_only()).unwrap_err();
    assert_eq!(error.code, LOCAL_MCP_CONFIG_INVALID);
    assert!(trust_card(&record, &machine.host_only())
        .resolved_command
        .is_none());
}

#[test]
fn newly_resolvable_command_goes_back_to_confirmation() {
    let machine = Machine::new();
    let before = fingerprint_for(&npx_record(None).draft, &machine.host_only());
    let (mut db, mut record) = trusted_db(&before);
    let search = machine.with_bundled();

    refresh_fingerprint(&db, &mut record, REFRESHED_AT_MS, &search).unwrap();

    let after = fingerprint_for(&record.draft, &search);
    assert_ne!(
        before, after,
        "resolving the bundled npx changes the fingerprint"
    );
    assert_eq!(record.launch_fingerprint.as_deref(), Some(after.as_str()));
    let stored = store::require(&db, SERVER_ID).unwrap();
    assert_eq!(stored.launch_fingerprint.as_deref(), Some(after.as_str()));
    assert!(!trust::is_trusted(&db, SERVER_ID, Some(&after)).unwrap());
    // 旧信任记录保留：设置页据此显示「启动配置在确认后变过」，启用开关先弹确认卡。
    let trusted = trust::trusted_fingerprint(&db, SERVER_ID).unwrap();
    assert_eq!(trusted.as_deref(), Some(before.as_str()));
    assert!(
        rule_paused(&db),
        "always-allow rules pause until re-confirmed"
    );
    let view = summary(&db, &stored, &McpPolicy::default(), &RuntimeStates::new()).unwrap();
    assert_eq!(view.status, McpServerStatus::Untrusted);

    // 确认卡带的是新指纹：按它重新确认后恢复信任与规则。
    let card = trust_card(&stored, &search);
    assert_eq!(card.fingerprint.as_deref(), Some(after.as_str()));
    trust::trust(&mut db, SERVER_ID, &after, None, REFRESHED_AT_MS).unwrap();
    assert!(trust::is_trusted(&db, SERVER_ID, Some(&after)).unwrap());
    assert!(!rule_paused(&db));
}

#[test]
fn command_found_on_host_path_keeps_its_fingerprint() {
    let machine = Machine::new();
    let system_npx = write_npx(machine.host.path());
    let before = fingerprint_for(&npx_record(None).draft, &machine.host_only());
    let (db, mut record) = trusted_db(&before);
    let search = machine.with_bundled();
    assert_eq!(search.resolve(NPX), Some(system_npx));

    refresh_fingerprint(&db, &mut record, REFRESHED_AT_MS, &search).unwrap();

    assert_eq!(record.launch_fingerprint.as_deref(), Some(before.as_str()));
    assert!(trust::is_trusted(&db, SERVER_ID, Some(&before)).unwrap());
    assert!(
        !rule_paused(&db),
        "unchanged fingerprint keeps rules active"
    );
}
