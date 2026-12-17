//! 提交后的文件型改写（接口-A §5.2）：中断后靠 pending 键续做，有 warning 时键留着等重跑。
use super::relocate_files::finish_relocation;
use super::tests::{insert_thread, request, workspace};
use super::*;
use crate::cicd::store::CicdStore;
use crate::storage::db::{runtime_get, workspace_upsert};
use tempfile::{tempdir, TempDir};

struct Fixture {
    user_root: TempDir,
    old_dir: TempDir,
    new_dir: TempDir,
}

fn fixture() -> Fixture {
    let fx = Fixture {
        user_root: tempdir().unwrap(),
        old_dir: tempdir().unwrap(),
        new_dir: tempdir().unwrap(),
    };
    let conn = open_user_db(fx.user_root.path()).unwrap();
    workspace_upsert(&conn, &workspace("ws-x", fx.old_dir.path())).unwrap();
    insert_thread(&conn, "thread-1", "ws-x");
    write_marker(fx.new_dir.path(), "ws-x").unwrap();
    fx
}

impl Fixture {
    fn plan(&self) -> WorkspaceReconcilePlan {
        workspace_relocate_dry_run(self.user_root.path(), "ws-x", self.new_dir.path().into())
            .unwrap()
    }

    fn pending(&self) -> Option<String> {
        let conn = open_user_db(self.user_root.path()).unwrap();
        runtime_get(&conn, &relocate_db::pending_key("ws-x")).unwrap()
    }
}

fn account_of(user_root: &Path, repo_root: &str) -> Option<String> {
    CicdStore::new(user_root)
        .binding(repo_root)
        .unwrap()
        .account_key
}

#[tokio::test]
async fn an_interrupted_relocation_resumes_from_the_pending_key() {
    let fx = fixture();
    let old_key = fx.old_dir.path().to_string_lossy().into_owned();
    CicdStore::new(fx.user_root.path())
        .update_binding(&old_key, |binding| {
            binding.account_key = Some("acct".into())
        })
        .unwrap();
    let plan = fx.plan();
    let new_key = plan.canonical_path.clone();

    // 库事务提交后、改文件型记录前「崩溃」：只做了库内部分。
    workspace_reconcile_apply_db(fx.user_root.path(), request(plan, true)).unwrap();
    assert!(fx.pending().is_some());
    assert_eq!(
        account_of(fx.user_root.path(), &old_key).as_deref(),
        Some("acct")
    );

    resume_pending_relocations(fx.user_root.path()).await;

    assert!(fx.pending().is_none(), "全部做完后删掉 pending 键");
    assert_eq!(
        account_of(fx.user_root.path(), &new_key).as_deref(),
        Some("acct")
    );
    assert_eq!(account_of(fx.user_root.path(), &old_key), None);
    assert_eq!(
        finish_relocation(fx.user_root.path(), "ws-x")
            .await
            .unwrap(),
        None,
        "没有 pending 时什么都不做"
    );
}

#[tokio::test]
async fn warnings_keep_the_pending_key_until_a_rerun_succeeds() {
    let fx = fixture();
    let old_file = fx.old_dir.path().join("a.rs");
    crate::edit_cache::seed_entry_for_test(fx.user_root.path(), "thread-1", &old_file, &old_file);
    let plan = fx.plan();
    let new_file = PathBuf::from(&plan.canonical_path).join("a.rs");
    // 新位置上已有同一文件的另一条记录：这一条搬不过去。
    let elsewhere = fx.user_root.path().join("elsewhere.rs");
    let collision = crate::edit_cache::seed_entry_for_test(
        fx.user_root.path(),
        "thread-1",
        &new_file,
        &elsewhere,
    );

    let applied = workspace_reconcile_apply_full(fx.user_root.path(), request(plan, true))
        .await
        .unwrap();

    let summary = applied.result.relocated.unwrap();
    assert_eq!(summary.rewritten.edit_cache, 0);
    assert_eq!(summary.warnings.len(), 1, "{:?}", summary.warnings);
    assert!(fx.pending().is_some(), "有 warning 时 pending 键留着");

    std::fs::remove_dir_all(&collision).unwrap();
    resume_pending_relocations(fx.user_root.path()).await;

    assert!(fx.pending().is_none());
    let origin = std::fs::read_to_string(collision.join("origin.txt")).unwrap();
    assert_eq!(Path::new(origin.trim()), new_file);
}
