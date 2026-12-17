//! Q315 后续：空 thread（`""` / 全空白）一律等同没带会话。
//! 本机有 open 外部任务时判「查不清」→ `NoExec`，且算外部会话；没有外部任务时照常 `Free`。

use super::exec_cap_tests::external_issue;
use super::fixtures::{create, db, parents, NOW};
use crate::issues::exec_cap::{self, ExecCap, ExecCategory, ExecOrigin};
use crate::issues::exec_cap_derive::{derive, derive_on, Derived};

const BLANKS: [&str; 3] = ["", "  ", "\t\n"];

fn is_unclear_no_exec(found: &Derived) -> bool {
    matches!(
        found,
        Derived::Capped {
            cap: ExecCap::NoExec,
            issue_id: None,
            ..
        }
    )
}

#[test]
fn blank_thread_with_open_external_is_unclear_no_exec() {
    let (dir, mut conn) = db();
    external_issue(&mut conn);
    for blank in BLANKS {
        let on = derive_on(&conn, Some(blank), &parents(&[]), NOW);
        assert!(is_unclear_no_exec(&on), "derive_on {blank:?}: {on:?}");
        let opened = derive(dir.path(), Some(blank), &parents(&[]));
        assert!(is_unclear_no_exec(&opened), "derive {blank:?}: {opened:?}");
        let host = exec_cap::derive_for(dir.path(), Some(blank));
        assert!(is_unclear_no_exec(&host), "derive_for {blank:?}: {host:?}");
        assert!(
            exec_cap::external_session_blocking(dir.path(), Some(blank)),
            "external_session_blocking {blank:?}"
        );
    }
}

#[test]
fn blank_thread_without_external_stays_free() {
    let (dir, mut conn) = db();
    create(&mut conn);
    for blank in BLANKS {
        assert_eq!(
            derive_on(&conn, Some(blank), &parents(&[]), NOW),
            Derived::Free
        );
        assert!(!exec_cap::external_session_blocking(
            dir.path(),
            Some(blank)
        ));
    }
}

#[tokio::test]
async fn blank_thread_route_paths_fail_closed() {
    use crate::security::server::routes::cicd::external_session;
    let (dir, mut conn) = db();
    external_issue(&mut conn);
    for blank in BLANKS {
        assert!(
            external_session(dir.path().to_path_buf(), Some(blank)).await,
            "external_session {blank:?}"
        );
        let denied = exec_cap::guard(
            dir.path().to_path_buf(),
            Some(blank.to_owned()),
            ExecOrigin::Agent,
            ExecCategory::CodeRun,
        )
        .await;
        assert!(denied.is_err(), "guard {blank:?}");
    }
}
