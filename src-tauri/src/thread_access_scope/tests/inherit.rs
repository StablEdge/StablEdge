//! 分叉继承：照抄来源对话的覆盖；抄不成就把新对话固定成受限（宁紧勿松），
//! 连受限也写不进去才报错，由调用方拦住这次分叉。
use super::*;
use crate::thread_access_scope::write::inherit_at;

use ScopeValue::{Full, Restricted};

fn stored(root: &Path, thread_id: &str) -> Option<ScopeValue> {
    store::load(root)
        .unwrap()
        .rows
        .get(thread_id)
        .map(|row| row.scope)
}

#[test]
fn inherit_copies_whatever_the_source_has() {
    let inherit = |from, global| next_scope(&WriteOp::Inherit { from: "a".into() }, from, global);
    // 照抄来源的覆盖，哪怕它此刻与全局相同；来源没有覆盖，新对话也没有。
    assert_eq!(inherit(Some(Full), Full), Some(Full));
    assert_eq!(inherit(Some(Restricted), Full), Some(Restricted));
    assert_eq!(inherit(None, Full), None);
}

#[test]
fn fallback_is_always_a_restricted_override() {
    // 不看来源、不看全局：全局此刻就是受限也要写成覆盖，不能落成「跟随全局」。
    for global in [Full, Restricted] {
        for from in [None, Some(Full), Some(Restricted)] {
            assert_eq!(
                next_scope(&WriteOp::InheritFallback, from, global),
                Some(Restricted)
            );
        }
    }
}

#[test]
fn inherit_copies_and_clears_through_the_store() {
    let dir = temp_root();
    let root = dir.path();
    let inherit = || inherit_at(root, "t1", "t2", Restricted, NOW).unwrap();
    set(root, "t1", Full, Restricted);
    let copied = inherit();
    assert_eq!(
        (copied.view.scope, copied.view.source),
        (Full, Source::Thread)
    );
    let payload = copied.payload.unwrap();
    assert_eq!(
        (payload.reason, payload.scope),
        (Reason::Inherited, Some(Full))
    );

    // 来源回到跟随全局后再继承：目标的覆盖也清掉。
    set(root, "t1", Restricted, Restricted);
    let cleared = inherit();
    assert_eq!(cleared.view.source, Source::Global);
    assert_eq!(cleared.payload.unwrap().scope, None);
    assert!(store::load(root).unwrap().rows.is_empty());
}

#[test]
fn failed_inherit_pins_the_new_thread_to_restricted_not_global() {
    let dir = temp_root();
    let root = dir.path();
    // 来源对话已经不在了，抄不成；此刻全局是全局模式。
    let change = inherit_at(root, "gone", "t2", Full, NOW).unwrap();
    assert_eq!(
        (change.view.scope, change.view.source),
        (Restricted, Source::Thread)
    );
    let payload = change.payload.unwrap();
    assert_eq!(
        (payload.reason, payload.scope),
        (Reason::Inherited, Some(Restricted))
    );
    assert_eq!(stored(root, "t2"), Some(Restricted));
    assert_eq!(lookup(root, "t2"), Lookup::Thread(Restricted));
    // 来源不受影响，也没有被顺手写上一行。
    assert_eq!(stored(root, "gone"), None);
}

#[test]
fn fallback_row_is_written_even_when_global_is_restricted_and_survives_a_later_relax() {
    let dir = temp_root();
    let root = dir.path();
    inherit_at(root, "gone", "t2", Restricted, NOW).unwrap();
    assert_eq!(stored(root, "t2"), Some(Restricted));
    // 之后全局放宽成全局模式：这个新对话仍然是受限。
    let view = with_cache_at(root, |cache| cache.view("t2", Full)).unwrap();
    assert_eq!((view.scope, view.source), (Restricted, Source::Thread));
    assert_eq!(Lookup::Thread(Restricted).resolve(Full), Restricted);
}

#[test]
fn inherit_errors_only_when_restricted_cannot_be_written_either() {
    let dir = temp_root();
    let root = dir.path();
    // 新对话本身不存在：没有地方可写，直接报错，什么都不落库。
    assert_eq!(
        inherit_at(root, "t1", "gone", Full, NOW),
        Err(WriteError::NotFound)
    );
    assert!(!table_exists(root));

    // 表在、结构不对：照抄和固定成受限都写不进去。
    open_user_db(root)
        .unwrap()
        .execute_batch(&format!(
            "CREATE TABLE {TABLE} (thread_id TEXT PRIMARY KEY);"
        ))
        .unwrap();
    let refused = inherit_at(root, "t1", "t2", Full, NOW);
    assert!(matches!(refused, Err(WriteError::Storage(_))));
    // 写不进去时读也读不出来，判定口按受限，不会落到全局。
    assert_eq!(lookup(root, "t2"), Lookup::Unavailable);
    assert_eq!(Lookup::Unavailable.resolve(Full), Restricted);
}
