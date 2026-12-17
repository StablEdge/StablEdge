//! 虚拟文件读取的结果形状（跨平台；Windows 以外只用到 [`VirtualRead::absent`]）。

/// 某个虚拟文件没能成为附件的原因；前端据此提示用户改用拖入。
///
/// 只有 Windows 读取会构造这些值；其它平台它只出现在返回形状里，按死代码放行。
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum VirtualPasteSkipReason {
    /// 超过单文件大小上限，或累计超过一次粘贴的总字节上限。
    TooLarge,
    /// 超过一次粘贴的文件个数上限。
    TooMany,
    /// 内容格式不支持（如 Outlook 邮件条目给的是 IStorage）。
    Unsupported,
    /// 描述损坏、读取失败或落盘失败。
    Unreadable,
}

/// 一次读取的结果：`items` 是 sink 产出的记录，`skipped` 按出现顺序记下每个跳过的文件。
#[derive(Debug)]
pub struct VirtualRead<T> {
    /// 剪贴板里是否有 `FileGroupDescriptorW`。
    pub found: bool,
    pub items: Vec<T>,
    pub skipped: Vec<VirtualPasteSkipReason>,
}

impl<T> VirtualRead<T> {
    /// 剪贴板里没有虚拟文件。
    pub fn absent() -> Self {
        Self {
            found: false,
            items: Vec::new(),
            skipped: Vec::new(),
        }
    }
}
