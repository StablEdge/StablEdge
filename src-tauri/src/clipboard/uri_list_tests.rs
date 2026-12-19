use super::parse_file_uris;
use std::path::PathBuf;

fn paths(list: &[&str]) -> Vec<PathBuf> {
    list.iter().map(PathBuf::from).collect()
}

#[test]
fn uri_list_skips_comments_and_blank_lines_with_crlf() {
    let data = b"# copied by test\r\nfile:///home/u/a.txt\r\n\r\nfile:///home/u/dir\r\n";
    assert_eq!(
        parse_file_uris(data),
        paths(&["/home/u/a.txt", "/home/u/dir"])
    );
}

#[test]
fn gnome_copied_files_copy_header_is_skipped() {
    let data = b"copy\nfile:///tmp/x.png\nfile:///tmp/y.pdf";
    assert_eq!(parse_file_uris(data), paths(&["/tmp/x.png", "/tmp/y.pdf"]));
}

#[test]
fn gnome_copied_files_cut_header_is_skipped() {
    let data = b"cut\nfile:///tmp/z.txt\n";
    assert_eq!(parse_file_uris(data), paths(&["/tmp/z.txt"]));
}

#[test]
fn percent_encoded_names_are_decoded() {
    let data = b"file:///home/u/%E6%8A%A5%E5%91%8A%20v2.docx";
    assert_eq!(parse_file_uris(data), paths(&["/home/u/报告 v2.docx"]));
}

#[test]
fn localhost_host_is_local() {
    let data = b"file://localhost/srv/data.csv";
    assert_eq!(parse_file_uris(data), paths(&["/srv/data.csv"]));
}

#[test]
fn remote_and_non_file_uris_are_skipped() {
    let data = b"sftp://host/a\nhttps://example.com/b\nfile://otherhost/c\nfile:///ok";
    assert_eq!(parse_file_uris(data), paths(&["/ok"]));
}

#[test]
fn trailing_nul_is_trimmed() {
    assert_eq!(parse_file_uris(b"file:///a\0"), paths(&["/a"]));
}

#[test]
fn empty_or_plain_text_gives_nothing() {
    assert!(parse_file_uris(b"").is_empty());
    assert!(parse_file_uris(b"just some words").is_empty());
}
