//! `/proc/<pid>/stat` 里的父进程号与进程名。X11 后端排除自己的子进程、终端版的自激排除
//! （`tui_bridge::focus::self_pids`）共用这一份解析。

/// stat 里用得到的两列。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Stat {
    pub ppid: u32,
    /// 第 2 列括号里的进程名（内核截到 15 个字符，同 `/proc/<pid>/comm`）。
    pub comm: String,
}

/// 解析一行 stat。第 2 列是带括号的进程名，里面可能有空格和括号，所以名字取第一个 `(` 到
/// 最后一个 `)` 之间，父进程号从最后一个 `)` 之后数第 2 列。括号都是单字节，切片不会切坏字符。
pub(crate) fn parse_stat(stat: &str) -> Option<Stat> {
    let open = stat.find('(')?;
    let close = stat.rfind(')')?;
    if close <= open {
        return None;
    }
    let ppid = stat[close + 1..].split_whitespace().nth(1)?.parse().ok()?;
    Some(Stat {
        ppid,
        comm: stat[open + 1..close].to_owned(),
    })
}

/// 读一个进程的 stat；进程已退出或读不了返回 `None`。
pub(crate) fn read_stat(pid: u32) -> Option<Stat> {
    std::fs::read_to_string(format!("/proc/{pid}/stat"))
        .ok()
        .and_then(|stat| parse_stat(&stat))
}

/// 此刻 `/proc` 下所有读得到的进程（读的过程中退出的、没权限读的跳过）。
pub(crate) fn all() -> Vec<(u32, Stat)> {
    let Ok(dir) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    dir.filter_map(Result::ok)
        .filter_map(|entry| entry.file_name().to_str()?.parse::<u32>().ok())
        .filter_map(|pid| Some((pid, read_stat(pid)?)))
        .collect()
}

/// 父进程号（X11 后端用；纯终端宿主没有那个后端）。
#[cfg_attr(not(feature = "focus-screen"), allow(dead_code))]
pub(crate) fn ppid(pid: u32) -> Option<u32> {
    read_stat(pid).map(|stat| stat.ppid)
}
