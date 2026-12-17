use super::*;

fn parse_err(line: &str) -> SerializableError {
    parse_response::<serde_json::Value>(1, line).expect_err("worker failure")
}

#[test]
fn worker_failure_passes_registered_code() {
    let err = parse_err(
        r#"{"id":1,"ok":false,"error":"sheet 9 missing","code":"OFFICE_SHEET_NOT_FOUND"}"#,
    );
    assert_eq!(err.code, super::super::worker_codes::OFFICE_SHEET_NOT_FOUND);
    assert_eq!(err.message, "sheet 9 missing");
}

#[test]
fn worker_failure_unregistered_code_falls_back() {
    let err = parse_err(r#"{"id":1,"ok":false,"error":"x","code":"NOT_REGISTERED"}"#);
    assert_eq!(err.code, codes::OFFICE_WORKER_REQUEST_FAILED);
}

#[test]
fn worker_failure_without_code_keeps_legacy_shape() {
    let err = parse_err(r#"{"id":1,"ok":false,"error":"boom"}"#);
    assert_eq!(err.code, codes::OFFICE_WORKER_REQUEST_FAILED);
    assert_eq!(err.message, "boom");
}

#[test]
fn excel_session_codes_pass_through() {
    for code in [
        super::super::worker_codes::OFFICE_XLSX_SESSION_GONE,
        super::super::worker_codes::OFFICE_XLSX_TOO_LARGE,
        super::super::worker_codes::OFFICE_XLSX_NOT_IMPLEMENTED,
        super::super::worker_codes::OFFICE_XLSX_ZIP_CORRUPT,
    ] {
        let line = format!(r#"{{"id":1,"ok":false,"error":"x","code":"{code}"}}"#);
        assert_eq!(parse_err(&line).code, code);
    }
}
