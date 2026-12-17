//! `upsert_skill` 的纯合并规则：传入行 + 库内旧行 → 最终行。不碰数据库、不读文件，
//! 便于单测，也让 upsert 的 IMMEDIATE 事务里只剩"读旧行 → 比对 → 必要时写"。

use super::SkillRow;
use std::path::Path;

/// 合并所需的上下文（事务外算好）。
pub(super) struct MergeInput<'a> {
    pub user_root: &'a Path,
    /// 宿主权威 hash；读不到目录时已回退为传入行的 hash，仍可能为空。
    pub dir_hash: String,
    pub now: i64,
    /// 新行需要分配 id 时的候选值（`MAX(id)+1`，由调用方在同一事务里查出）。
    pub next_id: i64,
}

/// 与旧行合并。**本地字段保留纪律**见 [`super::upsert_skill`]。
pub(super) fn merge_with_existing(
    mut row: SkillRow,
    existing: &SkillRow,
    input: &MergeInput<'_>,
) -> SkillRow {
    // sticky source：安装入口记录的来源是持久事实，不能被
    // sidecar 全量拉取（`pull_sidecar_skills_to_db` 以 `source=agent/builtin`
    // 回写）覆盖——否则一次同步就把上传 / 第三方 / 市场技能的来源标签抹掉，
    // 卸载路由（前端按 source 分流）与徽标随之失真。仅在"旧行是安装来源、
    // 新行是 sidecar 扫描来源"时保留旧 source，其余情况照常采用新值。
    //
    // 例外：随应用发布的内置 skill 永远赢得这个名字。sidecar 把内置名当保留名，
    // 用户目录下的同名副本在 `discover_skills` 里直接跳过
    // （SKILL_BUILTIN_SHADOW_IGNORED），所以实际生效的是内置那份。此时若仍按旧的
    // upload 来源展示，就是把一件与运行时不符的事告诉用户，还会给出一个卸载按钮——
    // 而它能删的只是那份从不被加载的影子副本。
    //
    // 判据用 `source_path` 而不是 `is_builtin`：安装来源的条目物理位于用户容器内，
    // 随应用发布的内置永远在容器之外（dev 是仓库目录，装机版是 sidecar 的解压目录）。
    // 这样既纠正了被遮蔽的名字，也保留了对历史误报 `is_builtin=true` 的第三方行的防护。
    // 路径为空是"来源不明"，不是"随应用发布"，此时继续沿用旧的保护。
    let incoming_is_app_shipped = row.source == "builtin"
        && !row.source_path.is_empty()
        && !Path::new(&row.source_path).starts_with(input.user_root);
    if matches!(
        existing.source.as_str(),
        "marketplace" | "thirdparty" | "upload"
    ) && matches!(row.source.as_str(), "agent" | "local" | "builtin")
        && !incoming_is_app_shipped
    {
        row.source = existing.source.clone();
        // 安装来源的条目物理位于用户目录；历史同步即使错误地送来
        // is_builtin=true，也不能让展示和卸载权限退化为内置 Skill。
        row.is_builtin = false;
    }
    let now = input.now;
    let keep_or = |old: i64, fallback: i64| if old > 0 { old } else { fallback };
    // 本地生命周期 / 用户设置 / 统计字段：沿用旧值。
    row.id = keep_or(existing.id, input.next_id);
    row.uuid = if existing.uuid.is_empty() {
        uuid::Uuid::new_v4().to_string()
    } else {
        existing.uuid.clone()
    };
    row.custom_name = existing.custom_name.clone();
    row.enabled = existing.enabled;
    row.created_at = keep_or(existing.created_at, now);
    // 安装时间是首次落地的事实；sidecar 全量拉取每次都传"现在"，不能覆盖它。
    row.installed_at = keep_or(existing.installed_at, keep_or(row.installed_at, now));
    row.use_count = existing.use_count;
    row.last_used_at = existing.last_used_at;
    // 内容变化 → 刷新 updated_at：宿主算得出 hash 时以 hash 变化为准；算不出时
    // 退而看 SKILL.md 解析出的描述 / 版本是否变了。否则沿用旧值。
    let content_changed = if input.dir_hash.is_empty() {
        row.description != existing.description || row.version != existing.version
    } else {
        input.dir_hash != existing.dir_hash
    };
    row.dir_hash = if input.dir_hash.is_empty() {
        existing.dir_hash.clone()
    } else {
        input.dir_hash.clone()
    };
    row.updated_at = if content_changed {
        now
    } else {
        keep_or(existing.updated_at, now)
    };
    // sidecar 又列出来了 = 目录重新可解析；清掉上一轮记的解析失败。
    row.sync_error = String::new();
    row
}

/// 首次录入：分配 id / uuid / 时间戳。
pub(super) fn fresh_row(mut row: SkillRow, input: &MergeInput<'_>) -> SkillRow {
    row.id = input.next_id;
    row.uuid = uuid::Uuid::new_v4().to_string();
    row.created_at = input.now;
    row.updated_at = input.now;
    if row.installed_at <= 0 {
        row.installed_at = input.now;
    }
    row.dir_hash = input.dir_hash.clone();
    row.sync_error = String::new();
    row
}
