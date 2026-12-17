//! 多窗口：对话归窗口。
//!
//! 一个对话同一时间只在一个工作区窗口里「打开」（出现在该窗口任一分栏的标签里）。各窗口经
//! `window_threads_sync` 整组上报自己打开着的对话，宿主在这里登记并硬校验：已被别的窗口登记的
//! 不登记。项目不受限，任何窗口都能切到任何项目（见 [`super::window_workspaces`]）。
//!
//! 另记「启动对话」：`thread_open_in_new_window` 为哪条对话开的新窗口，新窗口启动时取一次。
//! 两张表都是进程级内存量：窗口销毁时注销，账号切换时清空。

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Mutex, MutexGuard};

type Registry = BTreeMap<String, BTreeSet<String>>;

/// label → 该窗口打开着的对话 id。没有登记的窗口不留空集。
static REGISTRY: Mutex<Registry> = Mutex::new(BTreeMap::new());
/// label → 新窗口为之而开的对话 id（取后清掉）。
static BOOT: Mutex<BTreeMap<String, String>> = Mutex::new(BTreeMap::new());

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// [`sync`] 的结果。`rejected`：`(thread_id, owner_label)`，已被别的窗口登记、本次没登记的对话。
#[derive(Debug, Default, PartialEq, Eq)]
pub struct SyncOutcome {
    pub changed: bool,
    pub rejected: Vec<(String, String)>,
}

fn owner_in(map: &Registry, thread_id: &str, except: Option<&str>) -> Option<String> {
    map.iter()
        .find(|(label, ids)| Some(label.as_str()) != except && ids.contains(thread_id))
        .map(|(label, _)| label.clone())
}

fn put(map: &mut Registry, label: &str, ids: BTreeSet<String>) {
    if ids.is_empty() {
        map.remove(label);
    } else {
        map.insert(label.to_owned(), ids);
    }
}

/// 整组替换窗口 `label` 打开着的对话；已被别的窗口登记的不登记，放进 `rejected`。
pub fn sync(label: &str, ids: impl IntoIterator<Item = String>) -> SyncOutcome {
    let mut map = lock(&REGISTRY);
    let mut accepted = BTreeSet::new();
    let mut rejected = Vec::new();
    for id in ids.into_iter().filter(|id| !id.is_empty()) {
        match owner_in(&map, &id, Some(label)) {
            Some(owner) => rejected.push((id, owner)),
            None => {
                accepted.insert(id);
            }
        }
    }
    rejected.sort();
    rejected.dedup();
    let changed = map
        .get(label)
        .map_or(!accepted.is_empty(), |cur| *cur != accepted);
    put(&mut map, label, accepted);
    SyncOutcome { changed, rejected }
}

/// 打开着该对话的窗口。
pub fn owner_of(thread_id: &str) -> Option<String> {
    owner_in(&lock(&REGISTRY), thread_id, None)
}

/// 打开着该对话的其它窗口（不含 `except`）。
pub fn owner_except(thread_id: &str, except: &str) -> Option<String> {
    owner_in(&lock(&REGISTRY), thread_id, Some(except))
}

fn pairs(map: &Registry, except: Option<&str>) -> Vec<(String, String)> {
    map.iter()
        .filter(|(label, _)| Some(label.as_str()) != except)
        .flat_map(|(label, ids)| ids.iter().map(move |id| (id.clone(), label.clone())))
        .collect()
}

/// 全部登记：`(thread_id, window_label)`。
pub fn all() -> Vec<(String, String)> {
    pairs(&lock(&REGISTRY), None)
}

/// 除 `label` 以外各窗口的登记：`(thread_id, window_label)`。
pub fn except(label: &str) -> Vec<(String, String)> {
    pairs(&lock(&REGISTRY), Some(label))
}

/// 把对话登记到窗口 `label`。原先登记在 `from`（发起窗口）就移过来；在别的窗口则 `Err(owner)`。
pub fn assign(label: &str, thread_id: &str, from: Option<&str>) -> Result<(), String> {
    let mut map = lock(&REGISTRY);
    if let Some(owner) = owner_in(&map, thread_id, Some(label)) {
        if Some(owner.as_str()) != from {
            return Err(owner);
        }
        let mut rest = map.remove(&owner).unwrap_or_default();
        rest.remove(thread_id);
        put(&mut map, &owner, rest);
    }
    map.entry(label.to_owned())
        .or_default()
        .insert(thread_id.to_owned());
    Ok(())
}

/// 记下新窗口为之而开的对话。
pub fn set_boot(label: &str, thread_id: &str) {
    lock(&BOOT).insert(label.to_owned(), thread_id.to_owned());
}

/// 取出新窗口为之而开的对话，取后清掉。
pub fn take_boot(label: &str) -> Option<String> {
    lock(&BOOT).remove(label)
}

/// 窗口销毁：连同启动对话一起注销。返回是否确有对话登记（有才需要广播）。
pub fn forget(label: &str) -> bool {
    lock(&BOOT).remove(label);
    lock(&REGISTRY).remove(label).is_some()
}

/// 账号作用域切换：全部登记作废，窗口重载后重新上报。
#[cfg_attr(feature = "me", allow(dead_code))]
pub fn clear() {
    lock(&BOOT).clear();
    lock(&REGISTRY).clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|id| (*id).to_owned()).collect()
    }

    /// 登记表是进程级静态量：测试只用各自独有的 label 与对话 id，并在结束时清掉自己的登记。
    #[test]
    fn sync_replaces_own_threads_and_rejects_threads_open_elsewhere() {
        let a = "workspace-test-threads-sync-a";
        let b = "workspace-test-threads-sync-b";
        let out = sync(a, ids(&["t-sync-1", "t-sync-2"]));
        assert_eq!(
            out,
            SyncOutcome {
                changed: true,
                rejected: vec![]
            }
        );
        assert!(!sync(a, ids(&["t-sync-2", "t-sync-1"])).changed, "same set");

        let out = sync(b, ids(&["t-sync-2", "t-sync-3", ""]));
        assert!(out.changed);
        assert_eq!(out.rejected, vec![("t-sync-2".to_owned(), a.to_owned())]);
        assert_eq!(owner_of("t-sync-3").as_deref(), Some(b));
        assert_eq!(owner_except("t-sync-1", b).as_deref(), Some(a));
        assert_eq!(
            owner_except("t-sync-1", a),
            None,
            "own thread is not elsewhere"
        );
        assert!(all().contains(&("t-sync-1".to_owned(), a.to_owned())));
        assert!(!except(a).iter().any(|(_, label)| label == a));
        assert!(except(a).contains(&("t-sync-3".to_owned(), b.to_owned())));

        assert!(sync(a, Vec::new()).changed, "emptied");
        assert_eq!(owner_of("t-sync-1"), None);
        assert!(!forget(a), "empty set leaves no registration");
        assert!(forget(b));
        assert_eq!(owner_of("t-sync-3"), None);
    }

    #[test]
    fn assign_moves_from_the_caller_but_not_from_other_windows() {
        let caller = "workspace-test-threads-assign-caller";
        let other = "workspace-test-threads-assign-other";
        let fresh = "workspace-test-threads-assign-fresh";
        sync(caller, ids(&["t-assign-1"]));
        sync(other, ids(&["t-assign-2"]));

        assert_eq!(assign(fresh, "t-assign-1", Some(caller)), Ok(()));
        assert_eq!(owner_of("t-assign-1").as_deref(), Some(fresh));
        assert!(!forget(caller), "caller's only thread moved away");
        assert_eq!(
            assign(fresh, "t-assign-2", Some(caller)),
            Err(other.to_owned())
        );
        assert_eq!(assign(fresh, "t-assign-3", None), Ok(()));
        assert_eq!(assign(fresh, "t-assign-3", None), Ok(()), "idempotent");

        assert!(forget(fresh));
        assert!(forget(other));
        assert_eq!(owner_of("t-assign-1"), None);
    }

    #[test]
    fn boot_thread_is_taken_once_and_dropped_with_the_window() {
        let a = "workspace-test-threads-boot-a";
        let b = "workspace-test-threads-boot-b";
        set_boot(a, "t-boot-1");
        assert_eq!(take_boot(a).as_deref(), Some("t-boot-1"));
        assert_eq!(take_boot(a), None);
        set_boot(b, "t-boot-2");
        assert!(!forget(b), "boot alone is not a registration");
        assert_eq!(take_boot(b), None);
    }
}
