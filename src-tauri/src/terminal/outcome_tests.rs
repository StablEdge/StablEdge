use super::*;
use crate::ipc::constants::shell_outcome::{code_sources, hints, line, reasons};

fn wait_result() -> TerminalWaitResult {
    TerminalWaitResult {
        shell_id: "s".into(),
        status: TerminalStatus::Running,
        exit_code: None,
        output_delta: String::new(),
        cursor: 0,
        completed: false,
        matched: false,
        command_done: false,
        command_exit_code: None,
        command_done_supported: true,
        failure_line: None,
    }
}

fn done(code: i32, collapsed: bool) -> FinishedCommand {
    FinishedCommand {
        code: Some(code),
        collapsed,
        cd_stopped: false,
    }
}

fn json_str<T: Serialize>(value: T) -> String {
    serde_json::to_value(value)
        .expect("json")
        .as_str()
        .expect("string")
        .to_string()
}

#[test]
fn shell_outcome_serde_values_match_codegen_source() {
    // 宿主只构造这几个；cancelled / interrupted 由 sidecar 后台等待直接用 codegen 常量写。
    let host_reasons = [
        (ShellEndReason::Exited, reasons::EXITED),
        (ShellEndReason::Timeout, reasons::TIMEOUT),
        (ShellEndReason::SpawnFailed, reasons::SPAWN_FAILED),
        (ShellEndReason::Killed, reasons::KILLED),
        (ShellEndReason::CommandDone, reasons::COMMAND_DONE),
        (ShellEndReason::PatternMatched, reasons::PATTERN_MATCHED),
        (ShellEndReason::StillRunning, reasons::STILL_RUNNING),
    ];
    for (reason, value) in host_reasons {
        assert_eq!(json_str(reason), value);
    }
    let sidecar_only = [reasons::CANCELLED, reasons::INTERRUPTED];
    assert_eq!(host_reasons.len() + sidecar_only.len(), reasons::ALL.len());
    let hint_values = [
        (ShellEndHint::NoMatch, hints::NO_MATCH),
        (ShellEndHint::HasDiff, hints::HAS_DIFF),
        (ShellEndHint::CmdChain, hints::CMD_CHAIN),
        (ShellEndHint::BareExit, hints::BARE_EXIT),
        (ShellEndHint::NativeMasked, hints::NATIVE_MASKED),
        (ShellEndHint::CdFailed, hints::CD_FAILED),
    ];
    assert_eq!(hint_values.len(), hints::ALL.len());
    for (hint, value) in hint_values {
        assert_eq!(json_str(hint), value);
    }
    let sources = [
        CodeSource::Process,
        CodeSource::ShellIntegration,
        CodeSource::Collapsed,
        CodeSource::Unavailable,
    ];
    assert_eq!(sources.len(), code_sources::ALL.len());
    for (source, &(_, value)) in sources.iter().zip(code_sources::ALL) {
        assert_eq!(json_str(source), value);
    }
}

#[test]
fn shell_outcome_field_names_match_line_keys() {
    let mut outcome = ShellOutcome::timeout(60);
    outcome.pattern = Some("p".into());
    outcome.suspected_failure = true;
    outcome.hint = Some(ShellEndHint::NoMatch);
    outcome.last_native_code = Some(3);
    let value = serde_json::to_value(&outcome).expect("json");
    for key in [
        line::REASON,
        line::CODE,
        line::CODE_SOURCE,
        line::WAIT_SECS,
        line::PATTERN,
        line::SUSPECTED_FAILURE,
        line::HINT,
        line::LAST_NATIVE_CODE,
    ] {
        assert!(value.get(key).is_some(), "missing {key}");
    }
}

#[test]
fn shell_outcome_oneshot_exit_and_timeout() {
    let exited = ShellOutcome::exited(5);
    assert_eq!(exited.reason, ShellEndReason::Exited);
    assert_eq!(
        (exited.code, exited.code_source),
        (Some(5), CodeSource::Process)
    );
    let timeout = ShellOutcome::timeout(60);
    assert_eq!(timeout.reason, ShellEndReason::Timeout);
    assert_eq!((timeout.code, timeout.wait_secs), (None, Some(60)));
}

#[test]
fn shell_outcome_kill_keeps_last_command_code() {
    let killed = ShellOutcome::killed(Some(done(1, false)));
    assert_eq!(killed.reason, ShellEndReason::Killed);
    assert_eq!(
        (killed.code, killed.code_source),
        (Some(1), CodeSource::ShellIntegration)
    );
    let collapsed = ShellOutcome::killed(Some(done(1, true)));
    assert_eq!(collapsed.code_source, CodeSource::Collapsed);
    assert_eq!(
        ShellOutcome::killed(None).code_source,
        CodeSource::Unavailable
    );
}

#[test]
fn shell_outcome_session_status_mapping() {
    let running = ShellOutcome::from_session_status(TerminalStatus::Running, None);
    assert_eq!(running.reason, ShellEndReason::StillRunning);
    let failed = ShellOutcome::from_session_status(TerminalStatus::Failed, None);
    assert_eq!(
        (failed.reason, failed.code_source),
        (ShellEndReason::Exited, CodeSource::Unavailable)
    );
    let exited = ShellOutcome::from_session_status(TerminalStatus::Exited, Some(3));
    assert_eq!(
        (exited.code, exited.code_source),
        (Some(3), CodeSource::Process)
    );
}

#[test]
fn shell_outcome_read_reports_finished_command() {
    let finished = ShellOutcome::from_read(TerminalStatus::Running, None, Some(done(2, false)));
    assert_eq!(finished.reason, ShellEndReason::CommandDone);
    assert_eq!(finished.code, Some(2));
    let collapsed = ShellOutcome::from_read(TerminalStatus::Running, None, Some(done(1, true)));
    assert_eq!(collapsed.code_source, CodeSource::Collapsed);
    let gone = ShellOutcome::from_read(TerminalStatus::Killed, None, Some(done(2, false)));
    assert_eq!(gone.reason, ShellEndReason::Killed);
}

#[test]
fn shell_outcome_wait_precedence() {
    let mut result = wait_result();
    assert_eq!(
        ShellOutcome::from_wait(&result, None, 30, None),
        ShellOutcome::still_running(Some(30))
    );
    result.command_done = true;
    result.command_exit_code = Some(4);
    let finished = ShellOutcome::from_wait(&result, None, 30, None);
    assert_eq!(
        (finished.reason, finished.code, finished.code_source),
        (
            ShellEndReason::CommandDone,
            Some(4),
            CodeSource::ShellIntegration
        )
    );
    let collapsed = ShellOutcome::from_wait(&result, None, 30, Some(done(4, true)));
    assert_eq!(collapsed.code_source, CodeSource::Collapsed);
    // 会话最近一条的码与结果不同（等完又跑了一条）：它的标注不采信。
    let stale = ShellOutcome::from_wait(&result, None, 30, Some(done(1, true)));
    assert_eq!(stale.code_source, CodeSource::ShellIntegration);
    result.matched = true;
    let matched = ShellOutcome::from_wait(&result, Some("READY"), 30, None);
    assert_eq!(matched.reason, ShellEndReason::PatternMatched);
    assert_eq!(matched.pattern.as_deref(), Some("READY"));
    result.completed = true;
    result.status = TerminalStatus::Exited;
    result.exit_code = Some(0);
    assert_eq!(
        ShellOutcome::from_wait(&result, Some("READY"), 30, None).reason,
        ShellEndReason::Exited
    );
}

#[test]
fn shell_outcome_wait_woken_by_failure_is_suspected_still_running() {
    let mut result = wait_result();
    result.failure_line = Some("npm ERR! code 1".into());
    let woken = ShellOutcome::from_wait(&result, Some("READY"), 30, None);
    assert_eq!(woken.reason, ShellEndReason::StillRunning);
    assert_eq!(woken.code, None);
    assert!(woken.suspected_failure);
    // 同一拍里命令已经跑完 / 命中 pattern 时以它们为准，失败迹象不改结论。
    result.command_done = true;
    result.command_exit_code = Some(1);
    let finished = ShellOutcome::from_wait(&result, None, 30, None);
    assert_eq!(finished.reason, ShellEndReason::CommandDone);
    assert!(!finished.suspected_failure);
}

#[test]
fn shell_outcome_command_back_at_prompt_without_a_code_is_unavailable() {
    // Agent CMD 会话的兜底：回到了提示符但没有结束标记，不猜 0。
    let mut result = wait_result();
    result.command_done = true;
    let waited = ShellOutcome::from_wait(&result, None, 30, Some(FinishedCommand::plain(None)));
    assert_eq!(
        (waited.reason, waited.code, waited.code_source),
        (ShellEndReason::CommandDone, None, CodeSource::Unavailable)
    );
    let read = ShellOutcome::from_read(
        TerminalStatus::Running,
        None,
        Some(FinishedCommand::plain(None)),
    );
    assert_eq!(
        (read.code, read.code_source),
        (None, CodeSource::Unavailable)
    );
    let killed = ShellOutcome::killed(Some(FinishedCommand::plain(None)));
    assert_eq!(
        (killed.code, killed.code_source),
        (None, CodeSource::Unavailable)
    );
}

#[test]
fn shell_outcome_cd_stopped_command_has_a_real_code_and_hint() {
    let cd = FinishedCommand {
        code: Some(1),
        collapsed: false,
        cd_stopped: true,
    };
    let mut result = wait_result();
    result.command_done = true;
    result.command_exit_code = Some(1);
    let waited = ShellOutcome::from_wait(&result, None, 30, Some(cd));
    assert_eq!(
        (waited.reason, waited.code, waited.code_source, waited.hint),
        (
            ShellEndReason::CommandDone,
            Some(1),
            CodeSource::ShellIntegration,
            Some(ShellEndHint::CdFailed)
        )
    );
    let read = ShellOutcome::from_read(TerminalStatus::Running, None, Some(cd));
    assert_eq!(read.hint, Some(ShellEndHint::CdFailed));
    assert_eq!(
        ShellOutcome::killed(Some(cd)).hint,
        Some(ShellEndHint::CdFailed)
    );
}

#[test]
fn shell_outcome_optional_fields_are_omitted() {
    let value = serde_json::to_value(ShellOutcome::exited(0)).expect("json");
    assert!(value.get(line::WAIT_SECS).is_none());
    assert!(value.get(line::PATTERN).is_none());
    assert_eq!(value[line::CODE], 0);
}
