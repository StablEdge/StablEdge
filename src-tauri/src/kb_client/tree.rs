//! `op=tree` 对象树上的计数与同级顺序（前端 `bridgeKbTree.ts`、`textKbOrder.ts`）。
//! 空目录不计入可用数目：只有子树里（任意深度）有文件或文档的目录才算。

use super::api;
use super::constants::TEXT_KB_CONTAINER_NAME;
use super::error::KbError;
use super::http::StorageHttp;
use super::wire::{KnowledgeTree, StorageObject, TreeNode};
use std::cmp::Ordering;
use std::collections::HashMap;

/// 入口根下的一级节点。
pub(crate) struct EntryTree {
    pub(crate) children: Vec<TreeNode>,
    /// 节点超过云端单次上限被截断，数目只是下限。
    pub(crate) truncated: bool,
}

/// 子节点 uuid → 在 `op=tree` 同级中的位置。
pub(crate) type SiblingOrder = HashMap<String, usize>;

/// 文件或文档本身算有内容；目录要子树里有文件或文档。
pub(crate) fn has_content(node: &TreeNode) -> bool {
    !node.is_dir || node.children.iter().any(has_content)
}

/// 子树里文件与文档的个数（文档下挂的文档也算）。
pub(crate) fn content_count(node: &TreeNode) -> usize {
    let own = usize::from(!node.is_dir);
    own + node.children.iter().map(content_count).sum::<usize>()
}

/// 先找 `folder_uuid` 等于入口的根，找不到再取第一项（前端 `entryTree`）。
pub(crate) fn entry_tree_of(tree: KnowledgeTree, entry_uuid: &str) -> EntryTree {
    let truncated = tree.truncated;
    let mut items = tree.items;
    let index = items
        .iter()
        .position(|root| root.folder_uuid.as_deref() == Some(entry_uuid))
        .unwrap_or_default();
    let children = if index < items.len() {
        items.swap_remove(index).children
    } else {
        Vec::new()
    };
    EntryTree {
        children,
        truncated,
    }
}

pub(crate) async fn entry_tree(http: &StorageHttp, entry_uuid: &str) -> Result<EntryTree, KbError> {
    let tree = api::knowledge_tree(http, Some(entry_uuid)).await?;
    Ok(entry_tree_of(tree, entry_uuid))
}

pub(crate) fn container(tree: &EntryTree) -> Option<&TreeNode> {
    tree.children
        .iter()
        .find(|node| node.is_dir && node.name == TEXT_KB_CONTAINER_NAME)
}

/// 云盘一级的可用条目数，与入口下有内容的文本知识库数。
pub(crate) fn entry_counts(tree: &EntryTree) -> (usize, usize) {
    let items = tree
        .children
        .iter()
        .filter(|node| has_content(node))
        .count();
    let kbs = container(tree).map_or(0, |node| {
        node.children
            .iter()
            .filter(|kb| kb.is_dir && has_content(kb))
            .count()
    });
    (items, kbs)
}

/// 容器下各知识库 uuid → 文件与文档数。
pub(crate) fn kb_doc_counts(tree: &EntryTree) -> HashMap<String, usize> {
    container(tree)
        .map(|node| {
            node.children
                .iter()
                .filter_map(|kb| Some((kb.object_uuid.clone()?, content_count(kb))))
                .collect()
        })
        .unwrap_or_default()
}

/// 根节点直接子节点的顺序；只看第一项（前端 `siblingOrderFromTree`）。
pub(crate) fn sibling_order(tree: &KnowledgeTree) -> SiblingOrder {
    let mut order = SiblingOrder::new();
    if let Some(root) = tree.items.first() {
        for uuid in root.children.iter().filter_map(|c| c.object_uuid.as_ref()) {
            let position = order.len();
            order.insert(uuid.clone(), position);
        }
    }
    order
}

/// 后端规则里 `sort_order` 之后的部分：目录在前、名称码点、uuid 兜底。
/// Rust 的 `str` 按 UTF-8 字节比较，结果与按码点比较相同。
fn fallback(a: &StorageObject, b: &StorageObject) -> Ordering {
    b.is_dir
        .cmp(&a.is_dir)
        .then_with(|| a.name.cmp(&b.name))
        .then_with(|| a.uuid.cmp(&b.uuid))
}

/// 树里有的按树的顺序；树里没有的（树截断或刚创建）排在后面，按兜底规则排。
pub(crate) fn order_siblings(
    mut items: Vec<StorageObject>,
    order: &SiblingOrder,
) -> Vec<StorageObject> {
    items.sort_by(|a, b| match (order.get(&a.uuid), order.get(&b.uuid)) {
        (Some(left), Some(right)) => left.cmp(right),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => fallback(a, b),
    });
    items
}
