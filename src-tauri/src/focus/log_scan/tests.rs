use super::*;

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

fn scanner(keywords: &[&str], ignore: &[&str]) -> LogScanner {
    LogScanner::new(LineMatcher::new(&strings(keywords), &strings(ignore)))
}

fn hits(events: &[ScanEvent]) -> Vec<(String, String)> {
    events
        .iter()
        .filter_map(|e| match e {
            ScanEvent::Hit { line, excerpt, .. } => Some((line.clone(), excerpt.clone())),
            ScanEvent::Repeat { .. } => None,
        })
        .collect()
}

#[test]
fn matcher_skips_lines_with_an_ignore_word() {
    let m = LineMatcher::new(
        &strings(&["error"]),
        &strings(&["error_count=0", "/API/health"]),
    );
    assert_eq!(m.check("stats error_count=0 ok"), None);
    assert_eq!(m.check("GET /api/health error"), None);
    assert_eq!(m.check("ERROR db down"), Some("error".into()));
    assert_eq!(m.check("errors are fine"), None);
}

#[test]
fn camel_case_boundaries_count_as_word_starts() {
    let m = LineMatcher::new(&strings(&["Exception", "error"]), &[]);
    assert!(m.check("java.lang.NullPointerException: x").is_some());
    assert!(m.check("System.IO.IOException").is_some());
    assert!(m.check("NOEXCEPTION here").is_none());
    assert!(m.check("an unexceptional day").is_none());
    assert!(m.check("ConnectionError raised").is_some());
    assert!(m.check("Exception at start").is_some());
}

#[test]
fn error_class_ignores_numbers_times_and_ids() {
    let a = error_class("2026-10-17 13:01:02.123 ERROR order 88231 timeout after 3012ms");
    let b = error_class("2026-10-17 13:05:59.004 ERROR order 10 timeout after 5ms");
    assert_eq!(a, b);
    assert_ne!(a, error_class("2026-10-17 ERROR payment refused"));
}

#[test]
fn hit_carries_the_lines_before_and_after() {
    let now = Instant::now();
    let mut s = scanner(&["Exception"], &[]);
    let mut text = String::new();
    for i in 0..30 {
        text.push_str(&format!("info {i}\n"));
    }
    text.push_str("java.lang.IllegalStateException: boom\n");
    for i in 0..25 {
        text.push_str(&format!("  at frame {i}\n"));
    }
    let found = hits(&s.feed(&text, now));
    assert_eq!(found.len(), 1);
    let (line, excerpt) = &found[0];
    assert_eq!(line, "java.lang.IllegalStateException: boom");
    let lines: Vec<&str> = excerpt.lines().collect();
    assert_eq!(lines.len(), CONTEXT_LINES * 2 + 1);
    assert_eq!(lines[0], "info 10");
    assert_eq!(lines[CONTEXT_LINES], line.as_str());
    assert_eq!(lines.last().copied(), Some("  at frame 19"));
}

#[test]
fn short_tail_is_sent_after_the_wait() {
    let now = Instant::now();
    let mut s = scanner(&["error"], &[]);
    assert!(s.feed("a\nerror: disk full\nb\n", now).is_empty());
    assert!(hits(&s.tick(now + Duration::from_secs(1))).is_empty());
    let found = hits(&s.tick(now + PENDING_MAX_WAIT));
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].1, "a\nerror: disk full\nb");
}

#[test]
fn same_class_is_merged_into_a_count() {
    let now = Instant::now();
    let mut s = scanner(&["error"], &[]);
    let mut events = s.feed("12:00:01 error pool 7 exhausted\n", now);
    for i in 0..36 {
        events.extend(s.feed(&format!("12:00:{i:02} error pool {i} exhausted\n"), now));
    }
    events.extend(s.tick(now + PENDING_MAX_WAIT));
    assert_eq!(hits(&events).len(), 1);
    assert!(events.contains(&ScanEvent::Repeat {
        class_id: 1,
        count: 36
    }));
    // 计数没变就不再报。
    assert!(s.tick(now + PENDING_MAX_WAIT * 2).is_empty());
}

#[test]
fn class_rearms_after_staying_quiet() {
    let now = Instant::now();
    let mut s = scanner(&["error"], &[]);
    s.feed("error x\n", now);
    s.tick(now + PENDING_MAX_WAIT);
    let later = now + CLASS_QUIET + Duration::from_secs(1);
    s.tick(later);
    s.feed("error x\n", later);
    assert_eq!(hits(&s.tick(later + PENDING_MAX_WAIT)).len(), 1);
}

#[test]
fn new_classes_per_second_are_capped() {
    let now = Instant::now();
    let mut s = scanner(&["error"], &[]);
    s.feed("error a\nerror b\nerror c\nerror d\nerror e\n", now);
    assert_eq!(
        hits(&s.tick(now + PENDING_MAX_WAIT)).len(),
        MAX_FRESH_PER_TICK
    );
    // 被挤掉的类别下次出现时照常报。
    let next = now + PENDING_MAX_WAIT;
    s.feed("error d\n", next);
    assert_eq!(hits(&s.tick(next + PENDING_MAX_WAIT)).len(), 1);
}

#[test]
fn partial_lines_join_across_chunks() {
    let now = Instant::now();
    let mut s = scanner(&["failed"], &[]);
    s.feed("build fa", now);
    s.feed("iled with 3 errors\n", now);
    let found = hits(&s.tick(now + PENDING_MAX_WAIT));
    assert_eq!(found[0].0, "build failed with 3 errors");
    assert_eq!(s.lines_seen(), 1);
}

#[test]
fn validate_rejects_blank_or_too_many() {
    assert!(validate_patterns(&strings(&["error"]), &strings(&["health"])).is_ok());
    assert!(validate_patterns(&strings(&["error"]), &strings(&[" "])).is_err());
    let many: Vec<String> = (0..=MAX_IGNORE).map(|i| format!("k{i}")).collect();
    assert!(validate_patterns(&[], &many).is_err());
}
