use std::time::Duration;

use super::*;

fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|item| (*item).to_owned()).collect()
}

fn run(list: &[&str]) -> ExecArgs {
    match parse(&args(list), true) {
        Ok(Parsed::Run(parsed)) => *parsed,
        other => panic!("unexpected {other:?}"),
    }
}

#[test]
fn defaults_and_question_words() {
    let parsed = run(&["fix", "the", "bug"]);
    assert_eq!(parsed.question, Question::Text("fix the bug".into()));
    assert_eq!(parsed.mode, "agent_lite");
    assert_eq!(parsed.format, Format::Text);
    assert_eq!(parsed.timeout, None);
    assert!(!parsed.no_spawn && !parsed.verbose);
}

#[test]
fn both_value_spellings_and_repeated_images() {
    let parsed = run(&[
        "--cwd=/w",
        "--thread",
        "t1",
        "--mode",
        "plan",
        "--model=m",
        "--effort",
        "high",
        "--image",
        "a.png",
        "--image=b.png",
        "--output",
        "jsonl",
        "--timeout",
        "30",
        "--profile",
        "workspace-write",
        "--no-spawn",
        "-v",
        "q",
    ]);
    assert_eq!(parsed.cwd, Some(PathBuf::from("/w")));
    assert_eq!(parsed.thread.as_deref(), Some("t1"));
    assert_eq!(parsed.mode, "plan");
    assert_eq!(parsed.model.as_deref(), Some("m"));
    assert_eq!(parsed.effort.as_deref(), Some("high"));
    assert_eq!(parsed.images.len(), 2);
    assert_eq!(parsed.format, Format::Jsonl);
    assert_eq!(parsed.timeout, Some(Duration::from_secs(30)));
    assert_eq!(parsed.profile.as_deref(), Some("workspace-write"));
    assert!(parsed.no_spawn && parsed.verbose);
}

#[test]
fn zero_timeout_means_unlimited() {
    assert_eq!(run(&["--timeout", "0", "q"]).timeout, None);
}

#[test]
fn everything_after_double_dash_is_the_question() {
    assert_eq!(
        run(&["--", "--mode", "-x"]).question,
        Question::Text("--mode -x".into())
    );
}

#[test]
fn stdin_question() {
    assert_eq!(run(&["-"]).question, Question::Stdin);
    let piped = parse(&args(&["--output", "json"]), false);
    assert!(matches!(piped, Ok(Parsed::Run(ref p)) if p.question == Question::Stdin));
}

#[test]
fn errors() {
    let key = |list: &[&str]| parse(&args(list), true).unwrap_err().key;
    assert_eq!(key(&["--yolo", "q"]), "tui:exec.arg.unknown");
    assert_eq!(key(&["q", "--model"]), "tui:exec.arg.missingValue");
    assert_eq!(key(&["--mode", "team", "q"]), "tui:exec.arg.badValue");
    assert_eq!(key(&["--output", "xml", "q"]), "tui:exec.arg.badValue");
    assert_eq!(key(&["--timeout", "-1", "q"]), "tui:exec.arg.badValue");
    assert_eq!(key(&["--profile", "all", "q"]), "tui:exec.arg.badValue");
    assert_eq!(key(&["--cwd="]), "tui:exec.arg.badValue");
    assert_eq!(key(&[]), "tui:exec.arg.missingQuestion");
    let eleven: Vec<&str> = (0..=MAX_IMAGES)
        .flat_map(|_| ["--image", "a.png"])
        .collect();
    let mut eleven = eleven;
    eleven.push("q");
    assert_eq!(key(&eleven), "tui:exec.arg.tooManyImages");
}

#[test]
fn help_wins() {
    assert_eq!(parse(&args(&["q", "--help"]), true), Ok(Parsed::Help));
    assert_eq!(parse(&args(&["-h"]), true), Ok(Parsed::Help));
}

#[test]
fn profile_ranking() {
    assert!(wider_than("full", "read-only"));
    assert!(wider_than("workspace-write", "read-only"));
    assert!(!wider_than("read-only", "full"));
    assert!(!wider_than("read-only", "read-only"));
    assert!(!wider_than("odd", "read-only"));
}

#[test]
fn usage_lists_every_option_in_help() {
    let usage = usage("stabledge");
    for (flag, _) in OPTION_HELP {
        assert!(usage.contains(flag), "{flag} missing from usage");
    }
}
