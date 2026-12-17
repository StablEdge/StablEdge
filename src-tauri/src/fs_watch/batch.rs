//! 去抖与合并：把一段时间内的原始事件并成一批「哪些目录要重读、哪些路径没了、
//! 哪些文件变了」。
//!
//! 静默 [`DEBOUNCE_WINDOW`] 或攒满 [`MAX_BATCH_LATENCY`] 就出一批，两者取先到者；
//! 时间由调用方传入，便于测试不依赖真实时钟。

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use notify::event::{EventKind, ModifyKind};
use notify::Event;

use super::constants::{
    DEBOUNCE_WINDOW, MAX_BATCH_LATENCY, MAX_CHANGED_FILES_PER_BATCH, MAX_DIRS_PER_BATCH,
};
use super::ignore_rules::{IgnoreRules, Verdict};
use super::types::FsWatchChangedPayload;

#[derive(Debug, Clone, Copy)]
pub struct BatchTiming {
    pub debounce: Duration,
    pub max_latency: Duration,
    pub max_dirs: usize,
    pub max_files: usize,
}

impl Default for BatchTiming {
    fn default() -> Self {
        Self {
            debounce: DEBOUNCE_WINDOW,
            max_latency: MAX_BATCH_LATENCY,
            max_dirs: MAX_DIRS_PER_BATCH,
            max_files: MAX_CHANGED_FILES_PER_BATCH,
        }
    }
}

#[derive(Debug, Default)]
pub struct Batch {
    timing: BatchTiming,
    dirs: BTreeSet<PathBuf>,
    removed: BTreeSet<PathBuf>,
    overflow: bool,
    files: BTreeSet<PathBuf>,
    files_overflow: bool,
    tracked: bool,
    first_at: Option<Instant>,
    last_at: Option<Instant>,
}

/// 一个事件吸收后的副作用：忽略规则文件变了，调用方要重新加载规则。
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Absorbed {
    pub rules_changed: bool,
}

fn is_structural(kind: &EventKind) -> Option<bool> {
    match kind {
        EventKind::Access(_) => None,
        EventKind::Modify(ModifyKind::Name(_)) => Some(true),
        EventKind::Modify(_) => Some(false),
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Any | EventKind::Other => {
            Some(true)
        }
    }
}

impl Batch {
    pub fn new(timing: BatchTiming) -> Self {
        Self {
            timing,
            ..Self::default()
        }
    }

    fn touch(&mut self, now: Instant) {
        self.first_at.get_or_insert(now);
        self.last_at = Some(now);
    }

    fn add_dir(&mut self, dir: &Path) {
        if self.overflow {
            return;
        }
        self.dirs.insert(dir.to_path_buf());
        if self.dirs.len() > self.timing.max_dirs {
            self.mark_overflow();
        }
    }

    /// 记一个变更文件：集合去重；满了之后的新路径只置截断标记，不再增长。
    fn add_file(&mut self, path: &Path) {
        if self.files.contains(path) {
            return;
        }
        if self.files.len() >= self.timing.max_files {
            self.files_overflow = true;
            return;
        }
        self.files.insert(path.to_path_buf());
    }

    fn mark_overflow(&mut self) {
        self.overflow = true;
        self.dirs.clear();
        self.removed.clear();
    }

    pub fn absorb(&mut self, rules: &IgnoreRules, event: &Event, now: Instant) -> Absorbed {
        let mut absorbed = Absorbed::default();
        if event.need_rescan() {
            self.mark_overflow();
            self.files_overflow = true;
            self.tracked = true;
            self.touch(now);
            return absorbed;
        }
        let Some(structural) = is_structural(&event.kind) else {
            return absorbed;
        };
        for path in &event.paths {
            if rules.is_rule_file(path) {
                absorbed.rules_changed = true;
            }
            let verdict = rules.classify(path);
            match verdict {
                // 只因规则被忽略的目录（dist/、build/）里的内容修改：只报变更文件，
                // 不动目录列表和 git 状态；增删改名仍丢弃（构建时成批出现）。
                Verdict::Drop if !structural && rules.in_rule_ignored_dir(path) => {
                    // 目录自身的修改（Windows 上常见的 mtime 变化）不算文件变更，不出空批。
                    if !path.is_dir() {
                        self.touch(now);
                        self.add_file(path);
                    }
                    continue;
                }
                Verdict::Drop => continue,
                Verdict::StructureOnly if !structural => continue,
                Verdict::Track => self.tracked = true,
                Verdict::StructureOnly => {}
            }
            self.touch(now);
            let is_root = path.as_path() == rules.root();
            if !is_root && !path.is_dir() {
                self.add_file(path);
            }
            if !structural {
                continue;
            }
            if is_root {
                // 根本身被删 / 改名：目录列表说明不了什么，整树校准。
                self.mark_overflow();
                self.files_overflow = true;
                continue;
            }
            if let Some(parent) = path.parent() {
                self.add_dir(parent);
            }
            if !self.overflow && !path.exists() {
                self.removed.insert(path.clone());
            }
        }
        absorbed
    }

    pub fn is_empty(&self) -> bool {
        self.first_at.is_none()
    }

    /// 到出批时间了吗。
    pub fn due(&self, now: Instant) -> bool {
        match (self.first_at, self.last_at) {
            (Some(first), Some(last)) => {
                now.duration_since(last) >= self.timing.debounce
                    || now.duration_since(first) >= self.timing.max_latency
            }
            _ => false,
        }
    }

    /// 距离出批还要等多久；空批返回 `None`（一直等下一个事件）。
    pub fn wait_for(&self, now: Instant) -> Option<Duration> {
        let (first, last) = (self.first_at?, self.last_at?);
        let by_quiet = (last + self.timing.debounce).saturating_duration_since(now);
        let by_latency = (first + self.timing.max_latency).saturating_duration_since(now);
        Some(by_quiet.min(by_latency))
    }

    /// 取出这一批并清空；只吸收到无关事件（空批）时返回 `None`。
    pub fn take(&mut self, root: &str) -> Option<FsWatchChangedPayload> {
        if self.is_empty() {
            return None;
        }
        let payload = FsWatchChangedPayload {
            root: root.to_string(),
            dirs: lossy(&self.dirs),
            removed: lossy(&self.removed),
            overflow: self.overflow,
            tracked_changed: self.tracked,
            stopped: false,
            changed_files: lossy(&self.files),
            changed_files_overflow: self.files_overflow,
        };
        *self = Self::new(self.timing);
        Some(payload)
    }
}

fn lossy(paths: &BTreeSet<PathBuf>) -> Vec<String> {
    paths
        .iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect()
}
