use super::headless_flag::HEADLESS_ARG;
use super::*;

#[test]
fn headless_flag_is_detected_anywhere_in_argv() {
    assert!(is_headless_argv(["--foo", HEADLESS_ARG]));
    assert!(!is_headless_argv(["--headless-not"]));
    assert!(!is_headless_argv(Vec::<String>::new()));
}

#[test]
fn tokens_are_long_and_distinct() {
    let (a, b) = (new_token(), new_token());
    assert_ne!(a, b);
    assert!(a.len() >= 64);
}
