use std::path::PathBuf;

use super::*;

fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|arg| (*arg).to_owned()).collect()
}

#[test]
fn no_flag_means_start_the_host() {
    assert_eq!(requested_dir(&args(&[])), None);
    assert_eq!(requested_dir(&args(&["--version"])), None);
}

#[test]
fn flag_with_and_without_a_dir() {
    assert_eq!(
        requested_dir(&args(&[LOG_BUNDLE_ARG, "out"])),
        Some(Some(PathBuf::from("out")))
    );
    assert_eq!(requested_dir(&args(&[LOG_BUNDLE_ARG])), Some(None));
    assert_eq!(
        requested_dir(&args(&[LOG_BUNDLE_ARG, "--other"])),
        Some(None)
    );
}

#[test]
fn relative_dirs_become_absolute() {
    assert!(absolutize(PathBuf::from("out")).is_absolute());
}
