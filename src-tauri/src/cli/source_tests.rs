//! 来源（本机路径 / npx spec）创建后不可修改：跨来源的修改一律按 invalid-input 拒绝且不落盘。

use super::service;
use super::service_tests::{input, Recorder, MISSING};
use super::types::{CliToolEntry, CliToolPatch, CliToolSource, CliToolStatus};

fn stored(npx_spec: Option<&str>) -> CliToolEntry {
    CliToolEntry {
        name: "tool".to_owned(),
        path: Some("/bin/tool".to_owned()),
        version: None,
        summary: String::new(),
        secret_env_names: vec![],
        enabled: true,
        source: CliToolSource::Manual,
        status: CliToolStatus::Installed,
        last_checked_at: None,
        npx_spec: npx_spec.map(str::to_owned),
        npx_ignore_scripts: true,
        in_bundled_runtime: false,
        catalog_id: None,
    }
}

fn patch(path: Option<&str>, npx_spec: Option<&str>) -> CliToolPatch {
    CliToolPatch {
        path: path.map(str::to_owned),
        npx_spec: npx_spec.map(str::to_owned),
        ..CliToolPatch::default()
    }
}

#[test]
fn source_cannot_change_after_creation() {
    let abs = if cfg!(windows) {
        "C:\\bin\\tool.exe"
    } else {
        "/bin/tool"
    };
    let local = stored(None);
    let npx = stored(Some("cowsay@1.6.0"));
    // 反例：本机路径条目传非空 npx_spec；npx 条目传非空 path；npx 条目清空 spec；spec 不合规。
    for (entry, bad) in [
        (&local, patch(None, Some("cowsay@1.6.0"))),
        (&local, patch(Some(abs), Some("cowsay@1.6.0"))),
        (&npx, patch(Some(abs), None)),
        (&npx, patch(Some(abs), Some("cowsay@1.7.0"))),
        (&npx, patch(None, Some(""))),
        (&npx, patch(None, Some("cowsay@latest"))),
    ] {
        let error = service::patched_source(entry, &bad).expect_err("must reject");
        assert_eq!(error.code, None, "{bad:?} -> invalid input");
    }
    // 正例：None 表示不改；同一来源内的修改；另一来源的空串视同没给。
    assert_eq!(
        service::patched_source(&local, &patch(None, None)).expect("noop"),
        None
    );
    assert_eq!(
        service::patched_source(&npx, &patch(None, None)).expect("noop"),
        None
    );
    let moved = service::patched_source(&local, &patch(Some(abs), Some("")))
        .expect("path")
        .expect("redetect");
    assert_eq!((moved.path.as_deref(), moved.npx_spec), (Some(abs), None));
    let cleared = service::patched_source(&local, &patch(Some(""), None))
        .expect("clear path")
        .expect("redetect");
    assert_eq!(cleared.path, None);
    let bumped = service::patched_source(&npx, &patch(Some(""), Some("cowsay@1.7.0")))
        .expect("spec")
        .expect("redetect");
    assert_eq!(
        (bumped.path, bumped.npx_spec.as_deref()),
        (None, Some("cowsay@1.7.0"))
    );
}

#[tokio::test]
async fn update_rejects_a_source_switch_without_writing() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path();
    let rec = Recorder::default();
    service::add(root, input(MISSING), &rec.notify())
        .await
        .expect("add");
    rec.take();
    let switch = patch(None, Some("cowsay@1.6.0"));
    let error = service::update(root, MISSING, switch, &rec.notify())
        .await
        .expect_err("switch");
    assert_eq!(error.code, None);
    assert!(rec.take().is_empty());
    assert_eq!(service::list(root).expect("list")[0].npx_spec, None);
}
