//! 页面开始加载后等第一次心跳（纯逻辑，时间由调用方传入）。
//!
//! 常规卡死判定从第一次心跳才开始计时：页面在第一次心跳前就死了或卡住（入口脚本没跑完、
//! 一启动就卡死），原先永远检测不到。前端在入口模块求值时就发第一次心跳（早于 React 渲染，
//! 见 `src/main.tsx`），所以页面开始加载后足够久还没来，就按卡死记一次。

use std::collections::HashMap;
use std::time::{Duration, Instant};

/// 页面开始加载后多久还没有第一次心跳算卡死。取可见卡死阈值的两倍：冷启动慢的机器
/// （首次拉起 WebView2、磁盘慢）解析入口脚本也远用不了这么久，宁可晚报也不误报。
pub(crate) const FIRST_BEAT_DEADLINE: Duration = Duration::from_secs(180);
/// 事件 detail 里标明「一次心跳都没来」，与常规卡死的 `silent` 区分。
pub(crate) const FIRST_BEAT_MISSING: &str = "no first heartbeat";

/// 判定出的一次「第一次心跳没来」。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct FirstBeatMissing {
    pub label: String,
    pub waited: Duration,
}

impl FirstBeatMissing {
    /// 事件 detail：`<label> no first heartbeat <秒>s`。
    pub(crate) fn detail(&self) -> String {
        format!(
            "{} {FIRST_BEAT_MISSING} {}s",
            self.label,
            self.waited.as_secs()
        )
    }
}

#[derive(Debug)]
struct Armed {
    since: Instant,
    reported: bool,
}

/// 已开始加载、还没来第一次心跳的窗口。
#[derive(Debug, Default)]
pub(crate) struct FirstBeatWatch {
    armed: HashMap<String, Armed>,
}

impl FirstBeatWatch {
    /// 页面开始加载：从 `now` 起等第一次心跳（重新加载时重新计时）。
    pub(crate) fn arm(&mut self, label: &str, now: Instant) {
        self.armed.insert(
            label.to_string(),
            Armed {
                since: now,
                reported: false,
            },
        );
    }

    /// 第一次心跳到了，或窗口已销毁。
    pub(crate) fn disarm(&mut self, label: &str) {
        self.armed.remove(label);
    }

    /// 宿主自己被挂起过：没法判断是谁卡住，全部重新计时。
    pub(crate) fn restart_all(&mut self, now: Instant) {
        for armed in self.armed.values_mut() {
            armed.since = now;
        }
    }

    /// 返回新超时的窗口（每个窗口每次加载只报一次）。
    pub(crate) fn overdue(&mut self, now: Instant) -> Vec<FirstBeatMissing> {
        let mut missing = Vec::new();
        for (label, armed) in &mut self.armed {
            let waited = now.saturating_duration_since(armed.since);
            if !armed.reported && waited > FIRST_BEAT_DEADLINE {
                armed.reported = true;
                missing.push(FirstBeatMissing {
                    label: label.clone(),
                    waited,
                });
            }
        }
        missing.sort_by(|a, b| a.label.cmp(&b.label));
        missing
    }
}
