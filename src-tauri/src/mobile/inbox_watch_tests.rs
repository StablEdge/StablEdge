use super::*;

fn counts(todos: u32, channel_peers: u32) -> Counts {
    Counts {
        todos,
        channel_peers,
    }
}

fn online(conns: &[(&str, u64)]) -> Vec<(String, u64)> {
    conns
        .iter()
        .map(|(id, conn)| ((*id).to_owned(), *conn))
        .collect()
}

#[test]
fn first_frame_waits_for_the_snapshot_then_only_changes_go_out() {
    let mut watch = Watch::default();
    let start = Instant::now();
    assert!(watch.align(&online(&[("d1", 7)]), start));
    let (frames, wait) = watch.plan(counts(2, 1), start);
    assert!(frames.is_empty());
    assert_eq!(wait, Some(MIN_INTERVAL));

    let later = start + MIN_INTERVAL;
    let (frames, wait) = watch.plan(counts(2, 1), later);
    assert_eq!(wait, None);
    assert_eq!(
        frames,
        vec![(
            "d1".to_owned(),
            Body {
                cursor: 1,
                counts: counts(2, 1)
            }
        )]
    );
    let text = serde_json::to_value(frames[0].1).expect("body");
    assert_eq!(
        text,
        serde_json::json!({ "cursor": 1, "todos": 2, "channel_peers": 1 })
    );

    // 没变不推；变了但没到间隔就等。
    assert!(watch.plan(counts(2, 1), later + MIN_INTERVAL).0.is_empty());
    let (frames, wait) = watch.plan(counts(3, 1), later);
    assert!(frames.is_empty() && wait.is_some());
    let (frames, _) = watch.plan(counts(3, 1), later + MIN_INTERVAL);
    assert_eq!(frames[0].1.cursor, 2);
}

#[test]
fn reconnects_restart_the_cursor_and_offline_devices_drop() {
    let mut watch = Watch::default();
    let start = Instant::now();
    watch.align(&online(&[("d1", 1)]), start);
    let (frames, _) = watch.plan(counts(1, 0), start + MIN_INTERVAL);
    assert_eq!(frames[0].1.cursor, 1);

    let again = start + MIN_INTERVAL * 2;
    watch.align(&online(&[("d1", 2)]), again);
    let (frames, _) = watch.plan(counts(1, 0), again + MIN_INTERVAL);
    assert_eq!(
        frames[0].1.cursor, 1,
        "new connection counts from 1 and resends"
    );

    assert!(!watch.align(&online(&[]), again));
    assert!(watch.devices.is_empty());
}
