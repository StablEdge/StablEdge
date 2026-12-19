//! 从 `/proc/<pid>/stat` 读进程的启动时刻和所在会话。

const PROC_ROOT: &str = "/proc";
const STAT_FILE: &str = "stat";
/// 第 2 项（程序名）用括号包着，名字里可以有空格和括号，所以从最后一个右括号往后数。
const NAME_END: char = ')';
/// 去掉前两项（进程号、程序名）后从 0 数：状态是第 3 项，下标 0。
const STATE_INDEX_AFTER_NAME: usize = 0;
/// 会话号是 `stat` 的第 6 项，下标 3。
const SESSION_INDEX_AFTER_NAME: usize = 3;
/// 启动时刻是 `stat` 的第 22 项，下标 19。
const START_TIME_INDEX_AFTER_NAME: usize = 19;
/// 已退出、等人回收的进程。它还挂在会话里，但已经没有东西可结束。
const ZOMBIE_STATE: &str = "Z";

fn read_stat(pid: i32) -> Option<String> {
    let stat = std::fs::read(format!("{PROC_ROOT}/{pid}/{STAT_FILE}")).ok()?;
    Some(String::from_utf8_lossy(&stat).into_owned())
}

fn field_after_name(stat: &str, index: usize) -> Option<&str> {
    let (_, after_name) = stat.rsplit_once(NAME_END)?;
    after_name.split_ascii_whitespace().nth(index)
}

/// 进程的启动时刻（开机以来的时钟滴答数）。进程不存在（已被回收）返回 `None`。
/// 已退出但还没被回收的进程仍然读得到。
pub(super) fn start_time(pid: i32) -> Option<u64> {
    parse_start_time(&read_stat(pid)?)
}

pub(super) fn parse_start_time(stat: &str) -> Option<u64> {
    field_after_name(stat, START_TIME_INDEX_AFTER_NAME)?
        .parse()
        .ok()
}

/// 进程所在的会话号（等于会话首进程的进程号）。
pub(super) fn session_of(pid: i32) -> Option<i32> {
    parse_session(&read_stat(pid)?)
}

pub(super) fn parse_session(stat: &str) -> Option<i32> {
    field_after_name(stat, SESSION_INDEX_AFTER_NAME)?
        .parse()
        .ok()
}

/// 这个会话里还活着的进程。没有「按会话发信号」的系统调用，只能把 `/proc` 扫一遍。
pub(super) fn session_members(session: i32) -> Vec<i32> {
    let Ok(entries) = std::fs::read_dir(PROC_ROOT) else {
        return Vec::new();
    };
    entries
        .filter_map(|entry| entry.ok()?.file_name().to_str()?.parse::<i32>().ok())
        .filter(|pid| {
            read_stat(*pid).is_some_and(|stat| {
                parse_session(&stat) == Some(session)
                    && field_after_name(&stat, STATE_INDEX_AFTER_NAME) != Some(ZOMBIE_STATE)
            })
        })
        .collect()
}
