//! `fs_watch` 域对外类型：事件 payload 与命令返回值（经 specta 生成到前端）。

use serde::Serialize;

/// `fs_watch_changed` 事件 payload（`docs/events.md` §2.46）。只发给登记该根的窗口。
///
/// 前端按 `dirs` 重读这些目录的直接子项，按 `removed` 丢掉缓存里的整棵子树；
/// `overflow` / `stopped` 为真时目录列表不可信，整树校准一次。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct FsWatchChangedPayload {
    /// 监听根，原样回传前端登记时的字符串，前端按它找到对应的文件树。
    pub root: String,
    /// 子项有增删改名的目录（绝对路径，与 `fs_list_dir` 返回的路径同一写法）。
    pub dirs: Vec<String>,
    /// 已不存在的路径（删除 / 改名的旧名）。
    pub removed: Vec<String>,
    /// 这一批太大或系统丢了事件（需要重扫），`dirs` 不完整。
    pub overflow: bool,
    /// 有未被忽略的条目变化（含只改内容），git 状态可能变了，供前端按需节流刷新。
    pub tracked_changed: bool,
    /// 该根的监听因出错已停止，之后不会再有事件；前端回到原有刷新方式。
    pub stopped: bool,
    /// 这一批里变化过的文件（绝对路径，写法同 `dirs`），去重、按路径排序，最多
    /// `MAX_CHANGED_FILES_PER_BATCH` 条。含增删改名与内容修改；`.gitignore` 忽略目录里
    /// 只含已有文件的内容修改。供编辑器 / 预览判断要不要重载。
    pub changed_files: Vec<String>,
    /// `changed_files` 不完整（超过上限被截断，或系统要求重扫）；前端应把打开的文件都当作可能变了。
    pub changed_files_overflow: bool,
}

/// `fs_watch_track_roots` 的返回值。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct FsWatchStatus {
    /// 宿主总开关是否打开；关闭时 `watching` 恒为空。
    pub enabled: bool,
    /// 本窗口正在监听的根。
    pub watching: Vec<String>,
    /// 没有监听的根：越界、不存在、超出数量上限或启动失败。
    pub skipped: Vec<String>,
}
