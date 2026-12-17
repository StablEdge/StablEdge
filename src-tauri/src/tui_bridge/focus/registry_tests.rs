use super::super::entry::{STATE_LOST, STATE_WATCHING};
use super::super::lost::LostReason;
use super::*;
use crate::focus::capture::FocusTarget;
use crate::focus::region::{FocusRegions, RelativeRect};

fn session(thread_id: &str) -> FocusSession {
    let (events, _rx) = mpsc::unbounded_channel();
    FocusSession::new(
        thread_id.into(),
        Weak::new(),
        "盯着构建".into(),
        1_000,
        Arc::new(SelfExclusion::default()),
        events,
    )
}

fn terminal(session: &mut FocusSession, shell_id: &str, label: &str) -> WatchEntry {
    WatchEntry {
        watch_id: session.next_watch_id(),
        host_watch_id: Some(format!("host-{shell_id}")),
        key: format!("terminal:{shell_id}"),
        kind: WatchKind::Terminal,
        label: label.into(),
        target: None,
        shell_id: Some(shell_id.into()),
        regions: FocusRegions::default(),
        lost: None,
        saved_window: None,
        last_trigger: None,
    }
}

fn display(session: &mut FocusSession, index: u32) -> WatchEntry {
    WatchEntry {
        watch_id: session.next_watch_id(),
        host_watch_id: Some(format!("host-display-{index}")),
        key: format!("display:{index}"),
        kind: WatchKind::Display,
        label: format!("D{index}"),
        target: Some(FocusTarget::Display { index }),
        shell_id: None,
        regions: FocusRegions {
            crop: None,
            masks: vec![RelativeRect {
                x: 0.0,
                y: 0.0,
                width: 0.5,
                height: 0.5,
            }],
        },
        lost: None,
        saved_window: None,
        last_trigger: None,
    }
}

#[test]
fn watch_ids_are_short_and_sequential() {
    let mut s = session("thread-reg-ids");
    assert_eq!(s.next_watch_id(), "w1");
    assert_eq!(s.next_watch_id(), "w2");
}

#[test]
fn status_marks_lost_targets_and_carries_visual_settings() {
    let mut s = session("thread-reg-status");
    let t = terminal(&mut s, "s1", "PowerShell api");
    let mut d = display(&mut s, 0);
    d.lost = Some(LostReason::FrameLost);
    s.watches = vec![t, d];
    let status = s.status_json(2_000);
    assert_eq!(status["active"], true);
    assert_eq!(status["started_at_ms"], 1_000);
    let watches = status["watches"].as_array().unwrap();
    assert_eq!(watches[0]["state"], STATE_WATCHING);
    assert_eq!(watches[0]["lost"], Value::Null);
    assert_eq!(watches[0]["regions_set"], false);
    assert!(watches[0].get("target").is_none());
    assert_eq!(watches[1]["state"], STATE_LOST);
    assert_eq!(watches[1]["lost"], "frame_lost");
    assert_eq!(watches[1]["regions_set"], true);
    assert_eq!(watches[1]["target"]["kind"], "display");
    assert_eq!(watches[1]["regions"]["masks"].as_array().unwrap().len(), 1);
    assert_eq!(status["rate_limited_until_ms"], Value::Null);
}

#[test]
fn focus_head_lists_only_live_terminals_read_only() {
    let mut s = session("thread-reg-head");
    let live = terminal(&mut s, "s1", &"名".repeat(MAX_TERMINAL_LABEL_CHARS + 5));
    let mut gone = terminal(&mut s, "s2", "Bash");
    gone.lost = Some(LostReason::TerminalClosed);
    let d = display(&mut s, 1);
    s.watches = vec![live, gone, d];
    let head = s.focus_head();
    assert_eq!(head.system_prompt, "盯着构建");
    assert!(!head.remote);
    assert_eq!(head.terminals.len(), 1);
    assert_eq!(head.terminals[0].shell_id, "s1");
    assert!(!head.terminals[0].writable);
    assert_eq!(
        head.terminals[0].label.chars().count(),
        MAX_TERMINAL_LABEL_CHARS
    );
    assert_eq!(s.live_counts(), (1, 1));
}

#[test]
fn a_thread_already_focusing_wins_over_the_gui_check() {
    assert_eq!(start_block(true, true), Some(keys::THREAD_ACTIVE));
    assert_eq!(start_block(false, true), Some(keys::GUI_ACTIVE));
    assert_eq!(start_block(false, false), None);
}

#[test]
fn one_session_per_thread_and_events_route_by_host_watch_id() {
    let thread = "thread-reg-route";
    let mut s = session(thread);
    let entry = terminal(&mut s, "route-shell", "Bash");
    s.watches.push(entry);
    assert!(insert(s).is_ok());
    assert!(insert(session(thread)).is_err());
    assert!(is_active(thread));
    let routed = with_host_watch("host-route-shell", |session, index| {
        (
            session.thread_id.clone(),
            session.watches[index].watch_id.clone(),
        )
    });
    assert_eq!(routed, Some((thread.to_owned(), "w1".to_owned())));
    let gen = with_session(thread, |s| s.gen).unwrap();
    assert_eq!(with_session_gen(thread, gen + 1, |_| ()), None);
    assert!(remove(thread).is_some());
    assert!(!is_active(thread));
}

#[test]
fn inactive_status_has_the_same_fields() {
    let status = inactive_status("thread-x");
    assert_eq!(status["active"], false);
    assert_eq!(status["watches"], json!([]));
    assert_eq!(status["turns_this_hour"], 0);
}
