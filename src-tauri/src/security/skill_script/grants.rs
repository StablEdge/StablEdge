use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const BUILTIN_GRANT_IDLE_TTL: Duration = Duration::from_secs(30 * 60);
const BUILTIN_GRANT_CAPACITY: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct GrantKey {
    thread_id: String,
    skill_name: String,
}

#[derive(Debug, Clone)]
struct Grant {
    dir_hash: String,
    canonical_path: PathBuf,
    last_access: Instant,
}

#[derive(Debug, Default)]
pub struct BuiltinGrantStore {
    values: Mutex<HashMap<GrantKey, Grant>>,
}

impl BuiltinGrantStore {
    pub fn grant(&self, thread_id: &str, skill_name: &str, dir_hash: &str, canonical_path: &Path) {
        let mut values = self.values.lock().expect("builtin grant store poisoned");
        Self::prune_locked(&mut values);
        if values.len() >= BUILTIN_GRANT_CAPACITY {
            if let Some(oldest) = values
                .iter()
                .min_by_key(|(_, grant)| grant.last_access)
                .map(|(key, _)| key.clone())
            {
                values.remove(&oldest);
            }
        }
        values.insert(
            GrantKey {
                thread_id: thread_id.to_owned(),
                skill_name: skill_name.to_owned(),
            },
            Grant {
                dir_hash: dir_hash.to_owned(),
                canonical_path: canonical_path.to_path_buf(),
                last_access: Instant::now(),
            },
        );
    }

    pub fn consume(
        &self,
        thread_id: &str,
        skill_name: &str,
        dir_hash: &str,
        canonical_path: &Path,
    ) -> bool {
        let key = GrantKey {
            thread_id: thread_id.to_owned(),
            skill_name: skill_name.to_owned(),
        };
        let mut values = self.values.lock().expect("builtin grant store poisoned");
        Self::prune_locked(&mut values);
        let valid = values.get(&key).is_some_and(|grant| {
            grant.dir_hash == dir_hash && grant.canonical_path == canonical_path
        });
        if valid {
            if let Some(grant) = values.get_mut(&key) {
                grant.last_access = Instant::now();
            }
        } else {
            values.remove(&key);
        }
        valid
    }

    pub fn revoke(&self, thread_id: &str, skill_name: Option<&str>) -> usize {
        let mut values = self.values.lock().expect("builtin grant store poisoned");
        let before = values.len();
        values.retain(|key, _| {
            key.thread_id != thread_id
                || skill_name.is_some_and(|name| key.skill_name.as_str() != name)
        });
        before - values.len()
    }

    fn prune_locked(values: &mut HashMap<GrantKey, Grant>) {
        values.retain(|_, grant| grant.last_access.elapsed() < BUILTIN_GRANT_IDLE_TTL);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grant_is_bound_to_thread_skill_hash_and_path() {
        let store = BuiltinGrantStore::default();
        store.grant("thread-a", "pdf", "hash-a", Path::new("C:/skill"));
        assert!(store.consume("thread-a", "pdf", "hash-a", Path::new("C:/skill")));
        assert!(!store.consume("thread-b", "pdf", "hash-a", Path::new("C:/skill")));
        assert!(!store.consume("thread-a", "pdf", "hash-b", Path::new("C:/skill")));
    }
}
