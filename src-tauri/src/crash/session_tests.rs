use super::*;
use tempfile::tempdir;

const V1: &str = "0.4.4";
const V2: &str = "0.4.5";

fn marker(session: &str, version: &str) -> SessionMarker {
    SessionMarker {
        session: session.into(),
        started_at: "2025-01-01T00:00:00.000Z".into(),
        version: version.into(),
        pid: 1,
    }
}

fn end(session: &str, reason: ExitReason) -> ExitRecord {
    ExitRecord::new(
        ExitRecordKind::SessionEnd,
        reason,
        "t-end".into(),
        session,
        V1,
    )
}

fn panic_incident(session: &str) -> ExitRecord {
    let mut record = ExitRecord::new(
        ExitRecordKind::Incident,
        ExitReason::Panic,
        "t-panic".into(),
        session,
        V1,
    );
    record.location = Some("src/x.rs:1:2".into());
    record.payload = Some("boom".into());
    record
}

#[test]
fn first_run_has_no_previous_and_is_not_abnormal() {
    let (appended, status) = classify_previous(false, None, &[], V1, "now");
    assert!(appended.is_none());
    assert!(status.previous.is_none());
    assert!(!status.abnormal);
}

#[test]
fn clean_end_is_reported_as_previous_without_appending() {
    let records = vec![end("a", ExitReason::TrayExit)];
    let (appended, status) = classify_previous(false, None, &records, V1, "now");
    assert!(appended.is_none());
    assert_eq!(
        status.previous.map(|r| r.reason),
        Some(ExitReason::TrayExit)
    );
    assert!(!status.abnormal);
}

#[test]
fn leftover_marker_without_end_is_unclean() {
    let m = marker("a", V1);
    let (appended, status) = classify_previous(true, Some(&m), &[], V1, "now");
    let appended = appended.expect("unclean end must be appended");
    assert_eq!(appended.reason, ExitReason::Unclean);
    assert_eq!(appended.session, "a");
    assert_eq!(appended.at, "now");
    assert_eq!(appended.started_at.as_deref(), Some(m.started_at.as_str()));
    assert!(status.abnormal);
}

#[test]
fn corrupted_marker_is_still_unclean() {
    let (appended, status) = classify_previous(true, None, &[], V1, "now");
    assert_eq!(
        appended.map(|r| r.session),
        Some(UNKNOWN_SESSION.to_string())
    );
    assert!(status.abnormal);
}

#[test]
fn leftover_marker_with_panic_promotes_panic_to_end() {
    let m = marker("a", V1);
    let records = vec![panic_incident("a")];
    let (appended, status) = classify_previous(true, Some(&m), &records, V1, "now");
    let appended = appended.expect("panic end");
    assert_eq!(appended.kind, ExitRecordKind::SessionEnd);
    assert_eq!(appended.reason, ExitReason::Panic);
    assert_eq!(appended.location.as_deref(), Some("src/x.rs:1:2"));
    assert_eq!(appended.at, "t-panic");
    assert!(status.abnormal);
    assert!(
        status.incidents.is_empty(),
        "promoted panic is not listed twice"
    );
}

#[test]
fn panic_of_another_session_is_ignored() {
    let m = marker("b", V1);
    let records = vec![panic_incident("a")];
    let (appended, _) = classify_previous(true, Some(&m), &records, V1, "now");
    assert_eq!(appended.map(|r| r.reason), Some(ExitReason::Unclean));
}

#[test]
fn version_change_without_end_is_update_restart() {
    let m = marker("a", V1);
    let (appended, status) = classify_previous(true, Some(&m), &[], V2, "now");
    assert_eq!(appended.map(|r| r.reason), Some(ExitReason::UpdateRestart));
    assert!(!status.abnormal);
}

#[test]
fn marker_left_after_recorded_end_counts_as_clean() {
    let m = marker("a", V1);
    let records = vec![end("a", ExitReason::UserExit)];
    let (appended, status) = classify_previous(true, Some(&m), &records, V1, "now");
    assert!(appended.is_none());
    assert_eq!(
        status.previous.map(|r| r.reason),
        Some(ExitReason::UserExit)
    );
    assert!(!status.abnormal);
}

#[test]
fn incidents_of_previous_session_are_listed_for_clean_end() {
    let mut reload = panic_incident("a");
    reload.reason = ExitReason::WebviewReload;
    let records = vec![
        panic_incident("z"),
        reload.clone(),
        end("a", ExitReason::Normal),
    ];
    let (_, status) = classify_previous(false, None, &records, V1, "now");
    assert_eq!(status.incidents, vec![reload]);
    assert!(!status.abnormal);
}

#[test]
fn start_end_start_round_trip_on_disk() {
    let dir = tempdir().expect("tempdir");
    let (first, status) = start_in(dir.path(), V1, "t1");
    assert!(status.previous.is_none());
    assert!(dir.path().join(SESSION_MARKER_FILE).is_file());

    end_in(&first, ExitReason::TrayExit, "t2").expect("end");
    assert!(!dir.path().join(SESSION_MARKER_FILE).exists());

    let (second, status) = start_in(dir.path(), V1, "t3");
    let previous = status.previous.expect("previous");
    assert_eq!(previous.reason, ExitReason::TrayExit);
    assert_eq!(previous.session, first.session);
    assert_ne!(second.session, first.session);

    // 第二个会话不走 end_in，模拟被强杀。
    let (_, status) = start_in(dir.path(), V1, "t4");
    let previous = status.previous.expect("previous");
    assert_eq!(previous.reason, ExitReason::Unclean);
    assert_eq!(previous.session, second.session);
    assert!(status.abnormal);
}

#[test]
fn start_rolls_history_to_max_records() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join(EXIT_HISTORY_FILE);
    for i in 0..(EXIT_HISTORY_MAX_RECORDS + 5) {
        exit_store::append_record(&path, &end(&format!("s{i}"), ExitReason::Normal))
            .expect("append");
    }
    let _ = start_in(dir.path(), V1, "t");
    let records = exit_store::read_history(&path);
    assert_eq!(records.len(), EXIT_HISTORY_MAX_RECORDS);
    assert_eq!(
        records.last().map(|r| r.session.clone()),
        Some(format!("s{}", EXIT_HISTORY_MAX_RECORDS + 4))
    );
}

#[test]
fn incident_carries_session_identity() {
    let dir = tempdir().expect("tempdir");
    let (context, _) = start_in(dir.path(), V1, "t1");
    let record = incident(&context, ExitReason::RendererCrash, "t2".into());
    assert_eq!(record.kind, ExitRecordKind::Incident);
    assert_eq!(record.session, context.session);
    assert_eq!(record.started_at.as_deref(), Some("t1"));
}

#[test]
fn intent_is_none_until_an_exit_entry_registers_one() {
    let slot = Mutex::new(None);
    assert_eq!(read_intent(&slot), None);
}

#[test]
fn intent_keeps_the_first_registered_reason() {
    let slot = Mutex::new(None);
    register_intent(&slot, ExitReason::TrayExit);
    register_intent(&slot, ExitReason::Relaunch);
    assert_eq!(read_intent(&slot), Some(ExitReason::TrayExit));
}

#[test]
fn reading_the_intent_does_not_consume_it() {
    let slot = Mutex::new(None);
    register_intent(&slot, ExitReason::UserExit);
    assert_eq!(read_intent(&slot), Some(ExitReason::UserExit));
    assert_eq!(read_intent(&slot), Some(ExitReason::UserExit));
}
