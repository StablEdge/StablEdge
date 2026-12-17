use super::*;

type Loaded = Result<Option<&'static str>, &'static str>;

const STORED: Loaded = Ok(Some("session"));
const EMPTY: Loaded = Ok(None);
const BROKEN: Loaded = Err("AUTH_KEYRING_UNAVAILABLE");

#[test]
fn first_report_without_identity_is_nothing_and_asks_once() {
    let tracker = Tracker::new();
    let mut asked = 0;
    assert_eq!(
        tracker.reported(|| {
            asked += 1;
            false
        }),
        NOTHING
    );
    assert_eq!(tracker.reported(|| unreachable!("asked twice")), NOTHING);
    assert_eq!(asked, 1);
}

#[test]
fn first_report_with_identity_is_pending() {
    let tracker = Tracker::new();
    assert_eq!(tracker.reported(|| true), PENDING);
}

#[test]
fn load_result_decides_without_asking_identity() {
    let cases = [(STORED, PENDING), (EMPTY, NOTHING), (BROKEN, FAILED)];
    for (loaded, wire) in cases {
        let tracker = Tracker::new();
        tracker.loaded(&loaded);
        assert_eq!(tracker.reported(|| unreachable!("load came first")), wire);
    }
}

#[test]
fn later_load_overrides_identity_guess() {
    let tracker = Tracker::new();
    assert_eq!(tracker.reported(|| true), PENDING);
    tracker.loaded(&BROKEN);
    assert_eq!(tracker.reported(|| true), FAILED);
    tracker.loaded(&STORED);
    assert_eq!(tracker.reported(|| true), PENDING);
}

#[test]
fn clearing_the_session_means_nothing_to_restore() {
    let tracker = Tracker::new();
    tracker.loaded(&STORED);
    tracker.cleared();
    assert_eq!(tracker.reported(|| true), NOTHING);
}
