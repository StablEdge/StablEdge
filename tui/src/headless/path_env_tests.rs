use super::*;

fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|item| (*item).to_owned()).collect()
}

#[test]
fn add_appends_once() {
    assert_eq!(
        merged(r"C:\a;C:\b", r"C:\App\bin", true).as_deref(),
        Some(r"C:\a;C:\b;C:\App\bin")
    );
    assert_eq!(merged(r"C:\a;c:\app\BIN\", r"C:\App\bin", true), None);
    assert_eq!(
        merged("", r"C:\App\bin", true).as_deref(),
        Some(r"C:\App\bin")
    );
}

#[test]
fn remove_drops_only_matching_entries_and_empty_items() {
    assert_eq!(
        merged(r"C:\a;;C:\App\bin\;C:\b;c:\app\bin", r"C:\App\bin", false).as_deref(),
        Some(r"C:\a;C:\b")
    );
    assert_eq!(merged(r"C:\a;C:\b", r"C:\App\bin", false), None);
}

#[test]
fn similar_prefixes_are_not_the_same_dir() {
    assert_eq!(merged(r"C:\App\bin2", r"C:\App\bin", false), None);
}

#[test]
fn parses_action_and_dir() {
    assert_eq!(parse(&args(&["add", r"C:\x"])), Some((true, r"C:\x")));
    assert_eq!(parse(&args(&["remove", r"C:\x"])), Some((false, r"C:\x")));
    assert_eq!(parse(&args(&["add"])), None);
    assert_eq!(parse(&args(&["add", " "])), None);
    assert_eq!(parse(&args(&["drop", r"C:\x"])), None);
    assert_eq!(run(&args(&["add"])), EXIT_USAGE);
}
