use super::*;
use std::io::{Seek, Write};

#[test]
fn windows_argument_quoting_preserves_spaces_quotes_and_trailing_slash() {
    assert_eq!(quote_windows_arg("a b"), "\"a b\"");
    assert_eq!(quote_windows_arg("a\"b"), "\"a\\\"b\"");
    assert_eq!(quote_windows_arg("C:\\temp\\"), "\"C:\\temp\\\\\"");
}

#[test]
fn pipe_reader_caps_retained_bytes_while_draining() {
    let mut file = tempfile::tempfile().unwrap();
    file.write_all(&vec![b'x'; 32 * 1024]).unwrap();
    file.rewind().unwrap();
    let bytes = read_limited(file, 1024).unwrap();
    assert_eq!(bytes.len(), 1028);
}
