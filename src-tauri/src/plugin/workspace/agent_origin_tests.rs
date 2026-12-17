//! 插件来源发送的宿主校验（Q459 契约 §6、§7）：`agent.lite`、`agent.trigger` 任一即可；
//! 未授予、会话失效、请求不合格、编辑器 / 顶栏界面都拒，且每次都写一行审计；`workspace`
//! 会话的 page / workspace 只是前端自报的标注。开发预览在子模块 `agent_origin_preview_tests.rs`。

use super::*;
use crate::plugin::workspace::agent_surface_fixture::*;
use crate::plugin::workspace::editor_surface::EDITOR_SURFACE_KIND;
use crate::plugin::workspace::surface_capability::TOPBAR_SURFACE_KIND;

#[path = "agent_origin_preview_tests.rs"]
mod preview;

const RUN_ID: &str = "run-1";
const THREAD_ID: &str = "thread-1";
const MODEL_KEY: &str = "model-1";
const SUMMON_JSON: &str = r#"{"skills":["draw"],"capabilities":[]}"#;
const INELIGIBLE_FIELD: &str = "unattended";
const SELECT_SQL: &str = "SELECT run_id, plugin_id, plugin_version, workspace_id, surface_kind, \
     thread_id, model_key, summon, has_capture, outcome, reject_code FROM plugin_agent_run \
     ORDER BY rowid";

/// 读回的一行审计（不含时间）。
#[derive(Debug, PartialEq, Eq)]
struct Stored {
    run_id: String,
    plugin_id: String,
    plugin_version: Option<String>,
    workspace_id: Option<String>,
    surface_kind: String,
    thread_id: Option<String>,
    model_key: Option<String>,
    summon: Option<String>,
    has_capture: bool,
    outcome: String,
    reject_code: Option<String>,
}

fn stored_rows(user_root: &std::path::Path) -> Vec<Stored> {
    let conn = crate::storage::db::open_user_db(user_root).expect("db");
    let mut statement = conn.prepare(SELECT_SQL).expect("prepare");
    let rows = statement.query_map([], |row| {
        Ok(Stored {
            run_id: row.get(0)?,
            plugin_id: row.get(1)?,
            plugin_version: row.get(2)?,
            workspace_id: row.get(3)?,
            surface_kind: row.get(4)?,
            thread_id: row.get(5)?,
            model_key: row.get(6)?,
            summon: row.get(7)?,
            has_capture: row.get(8)?,
            outcome: row.get(9)?,
            reject_code: row.get(10)?,
        })
    });
    rows.expect("query").map(|row| row.expect("row")).collect()
}

fn only_row(user_root: &std::path::Path) -> Stored {
    let mut rows = stored_rows(user_root);
    assert_eq!(rows.len(), 1, "exactly one audit row");
    rows.remove(0)
}

fn input(instance_id: &str) -> PluginAgentRunInput {
    PluginAgentRunInput {
        instance_id: instance_id.to_owned(),
        run_id: RUN_ID.to_owned(),
        declared_plugin_id: PLUGIN_ID.to_owned(),
        declared_surface_kind: WORKSPACE_SURFACE_KIND.to_owned(),
        thread_id: THREAD_ID.to_owned(),
        model_key: Some(MODEL_KEY.to_owned()),
        summon: Some(SUMMON_JSON.to_owned()),
        has_capture: true,
        ineligible_field: None,
    }
}

fn admitted(surface_kind: &str) -> AdmittedAgentRun {
    AdmittedAgentRun {
        plugin_id: PLUGIN_ID.to_owned(),
        surface_kind: surface_kind.to_owned(),
    }
}

#[test]
fn either_lite_or_trigger_is_enough() {
    for grant in [AGENT_LITE, AGENT_TRIGGER] {
        let fixture = fixture(&[grant]);
        let instance = fixture.open(WORKSPACE_SURFACE_KIND);
        let result = fixture.service.admit_agent_run(&input(&instance));
        assert_eq!(result, Ok(admitted(WORKSPACE_SURFACE_KIND)), "{grant}");
    }
}

#[test]
fn an_accepted_run_writes_one_full_audit_row() {
    let fixture = fixture(&[AGENT_LITE]);
    let instance = fixture.open(WORKSPACE_SURFACE_KIND);
    fixture
        .service
        .admit_agent_run(&input(&instance))
        .expect("admitted");
    let expected = Stored {
        run_id: RUN_ID.to_owned(),
        plugin_id: PLUGIN_ID.to_owned(),
        plugin_version: Some(PLUGIN_VERSION.to_owned()),
        workspace_id: Some(WORKSPACE_ID.to_owned()),
        surface_kind: WORKSPACE_SURFACE_KIND.to_owned(),
        thread_id: Some(THREAD_ID.to_owned()),
        model_key: Some(MODEL_KEY.to_owned()),
        summon: Some(SUMMON_JSON.to_owned()),
        has_capture: true,
        outcome: OUTCOME_ACCEPTED.to_owned(),
        reject_code: None,
    };
    assert_eq!(only_row(fixture.root.path()), expected);
}

#[test]
fn a_surface_without_lite_or_trigger_is_denied_and_audited() {
    let fixture = fixture(&[AGENT_CONTEXT, AGENT_EVENTS, AGENT_CAPTURE]);
    let instance = fixture.open(WORKSPACE_SURFACE_KIND);
    let result = fixture.service.admit_agent_run(&input(&instance));
    assert_eq!(result, Err(AgentRunRejection::PermissionDenied));
    let row = only_row(fixture.root.path());
    let code = Some(errors::PLUGIN_WORKSPACE_PERMISSION_DENIED);
    assert_eq!(row.outcome, OUTCOME_REJECTED);
    assert_eq!(row.reject_code.as_deref(), code);
    assert_eq!(row.plugin_id, PLUGIN_ID);
    assert_eq!(row.surface_kind, WORKSPACE_SURFACE_KIND);
}

/// 未知实例、关掉的会话、过期被清的会话都报会话过期；审计只能记前端自报的插件 id（截断），
/// 界面记 `unknown`。
#[test]
fn missing_sessions_are_expired_and_audited_with_the_declared_plugin() {
    let fixture = fixture(&[AGENT_LITE]);
    let service = &fixture.service;
    let closed = fixture.open(WORKSPACE_SURFACE_KIND);
    service.close(&closed);
    let pruned = fixture.open(WORKSPACE_SURFACE_KIND);
    for record in service.sessions.write().expect("sessions").values_mut() {
        record.expires_at = 0;
    }
    service.prune_expired();
    let long_plugin_id = "p".repeat(MAX_ORIGIN_FIELD_CHARS + 1);
    let instances = ["missing", closed.as_str(), pruned.as_str()];
    for (index, instance) in instances.iter().enumerate() {
        let mut request = input(instance);
        request.run_id = format!("{RUN_ID}-{index}");
        request.declared_plugin_id = long_plugin_id.clone();
        let result = service.admit_agent_run(&request);
        assert_eq!(result, Err(AgentRunRejection::SessionExpired), "{instance}");
    }
    let rows = stored_rows(fixture.root.path());
    assert_eq!(rows.len(), instances.len());
    let code = Some(errors::PLUGIN_WORKSPACE_SESSION_EXPIRED);
    for row in rows {
        assert_eq!(row.plugin_id.chars().count(), MAX_ORIGIN_FIELD_CHARS);
        assert_eq!(row.surface_kind, UNKNOWN_SURFACE_KIND);
        assert_eq!((row.plugin_version, row.workspace_id), (None, None));
        assert_eq!(row.reject_code.as_deref(), code);
    }
}

/// 不合格的请求（如 `unattended`）报请求无效；没授予时先报无权限。
#[test]
fn an_ineligible_request_is_invalid_after_the_permission_check() {
    let granted = fixture(&[AGENT_LITE]);
    let instance = granted.open(WORKSPACE_SURFACE_KIND);
    let mut request = input(&instance);
    request.ineligible_field = Some(INELIGIBLE_FIELD);
    let result = granted.service.admit_agent_run(&request);
    assert_eq!(result, Err(AgentRunRejection::InvalidRequest));
    let row = only_row(granted.root.path());
    assert_eq!(row.outcome, OUTCOME_REJECTED);
    let code = Some(errors::PLUGIN_WORKSPACE_INVALID_REQUEST);
    assert_eq!(row.reject_code.as_deref(), code);
    let ungranted = fixture(&[]);
    let instance = ungranted.open(WORKSPACE_SURFACE_KIND);
    let mut request = input(&instance);
    request.ineligible_field = Some(INELIGIBLE_FIELD);
    let result = ungranted.service.admit_agent_run(&request);
    assert_eq!(result, Err(AgentRunRejection::PermissionDenied));
}

#[test]
fn a_window_session_may_send_and_is_always_window() {
    let fixture = fixture(&[AGENT_LITE]);
    let instance = fixture.open(WINDOW_SURFACE_KIND);
    let mut request = input(&instance);
    request.declared_surface_kind = PAGE_ORIGIN_SURFACE_KIND.to_owned();
    let result = fixture.service.admit_agent_run(&request);
    assert_eq!(result, Ok(admitted(WINDOW_SURFACE_KIND)));
    let row = only_row(fixture.root.path());
    assert_eq!(row.surface_kind, WINDOW_SURFACE_KIND);
}

/// 编辑器与顶栏即使授予了也拒，审计记宿主看到的真实界面类型。
#[test]
fn editor_and_topbar_sessions_are_denied_with_their_real_kind() {
    for surface_kind in [EDITOR_SURFACE_KIND, TOPBAR_SURFACE_KIND] {
        let fixture = fixture(&[AGENT_LITE, AGENT_TRIGGER]);
        let instance = fixture.open(surface_kind);
        let result = fixture.service.admit_agent_run(&input(&instance));
        let denied = Err(AgentRunRejection::PermissionDenied);
        assert_eq!(result, denied, "{surface_kind}");
        let row = only_row(fixture.root.path());
        assert_eq!(row.surface_kind, surface_kind);
        assert_eq!(row.outcome, OUTCOME_REJECTED);
    }
}

/// `workspace` 会话里前端报 `page` 照用，报别的一律改成 `workspace`；只作审计标注。
#[test]
fn a_workspace_session_keeps_page_and_normalizes_everything_else() {
    let cases = [
        (PAGE_ORIGIN_SURFACE_KIND, PAGE_ORIGIN_SURFACE_KIND),
        (WORKSPACE_SURFACE_KIND, WORKSPACE_SURFACE_KIND),
        (WINDOW_SURFACE_KIND, WORKSPACE_SURFACE_KIND),
        (EDITOR_SURFACE_KIND, WORKSPACE_SURFACE_KIND),
        ("", WORKSPACE_SURFACE_KIND),
    ];
    for (declared, forwarded) in cases {
        let fixture = fixture(&[AGENT_LITE]);
        let instance = fixture.open(WORKSPACE_SURFACE_KIND);
        let mut request = input(&instance);
        request.declared_surface_kind = declared.to_owned();
        let result = fixture.service.admit_agent_run(&request);
        assert_eq!(result, Ok(admitted(forwarded)), "{declared}");
        assert_eq!(only_row(fixture.root.path()).surface_kind, forwarded);
    }
}

/// 空的或超长的 `run_id` 不受理；审计行改用宿主生成的 uuid，不记那个值。
#[test]
fn an_invalid_run_id_is_rejected_and_audited_under_a_host_uuid() {
    let too_long = "r".repeat(MAX_ORIGIN_FIELD_CHARS + 1);
    for run_id in [String::new(), too_long] {
        let fixture = fixture(&[AGENT_LITE]);
        let instance = fixture.open(WORKSPACE_SURFACE_KIND);
        let mut request = input(&instance);
        request.run_id = run_id.clone();
        let result = fixture.service.admit_agent_run(&request);
        assert_eq!(result, Err(AgentRunRejection::InvalidRequest));
        let row = only_row(fixture.root.path());
        assert_ne!(row.run_id, run_id);
        let parsed = uuid::Uuid::parse_str(&row.run_id);
        assert!(parsed.is_ok(), "{}", row.run_id);
    }
    let fixture = fixture(&[AGENT_LITE]);
    let instance = fixture.open(WORKSPACE_SURFACE_KIND);
    let mut request = input(&instance);
    request.run_id = "r".repeat(MAX_ORIGIN_FIELD_CHARS);
    assert!(fixture.service.admit_agent_run(&request).is_ok());
}
