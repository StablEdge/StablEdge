//! 搜索用的「文档 → 所属知识库」索引（前端 `bridgeKb.ts` 的 `docIndex` / `allDocIndex`）。
//! 进程内缓存 [`INDEX_TTL`]，键是 `(auth_context_id, 入口)`：切账号或切企业后不会看到上一个身份的索引
//! （前端只按入口缓存，这里更严）。写帧之后整体作废。

use super::api;
use super::constants::INDEX_TTL;
use super::error::KbError;
use super::http::StorageHttp;
use super::textkb::{find_container, list_kb_documents, list_knowledge_bases};
use futures_util::future::{join_all, try_join_all};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Instant;

/// 一篇文档与它所属的知识库。
#[derive(Debug, Clone)]
pub(crate) struct Owner {
    pub(crate) kb_uuid: String,
    pub(crate) kb_name: String,
    pub(crate) doc_uuid: String,
    pub(crate) doc_name: String,
}

pub(crate) type DocIndex = HashMap<String, Owner>;

type CacheKey = (String, String);

#[derive(Default)]
pub(crate) struct DocIndexCache {
    entries: Mutex<HashMap<CacheKey, (Instant, Arc<DocIndex>)>>,
}

impl DocIndexCache {
    fn get(&self, key: &CacheKey) -> Option<Arc<DocIndex>> {
        let entries = self.entries.lock().unwrap_or_else(PoisonError::into_inner);
        entries
            .get(key)
            .filter(|(at, _)| at.elapsed() < INDEX_TTL)
            .map(|(_, index)| index.clone())
    }

    fn put(&self, key: CacheKey, index: Arc<DocIndex>) {
        let mut entries = self.entries.lock().unwrap_or_else(PoisonError::into_inner);
        entries.retain(|_, (at, _)| at.elapsed() < INDEX_TTL);
        entries.insert(key, (Instant::now(), index));
    }

    pub(crate) fn clear(&self) {
        self.entries
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
    }
}

/// 离开作用域时作废索引：写帧被调用方的截止时间中途取消时也作废（写请求可能已经到了云端）。
pub(crate) struct ClearOnDrop<'a>(pub(crate) &'a DocIndexCache);

impl Drop for ClearOnDrop<'_> {
    fn drop(&mut self) {
        self.0.clear();
    }
}

async fn build(http: &StorageHttp, entry_uuid: &str) -> Result<DocIndex, KbError> {
    let mut index = DocIndex::new();
    let Some(container) = find_container(http, entry_uuid).await? else {
        return Ok(index);
    };
    let kbs = list_knowledge_bases(http, &container.uuid).await?;
    let lists = try_join_all(kbs.iter().map(|kb| list_kb_documents(http, &kb.uuid))).await?;
    for (kb, list) in kbs.iter().zip(lists) {
        for doc in list.items {
            let owner = Owner {
                kb_uuid: kb.uuid.clone(),
                kb_name: kb.name.clone(),
                doc_uuid: doc.uuid.clone(),
                doc_name: doc.name,
            };
            index.insert(doc.uuid, owner);
        }
    }
    Ok(index)
}

/// 入口下文本知识库里所有文档 → 所属知识库；任一知识库列表失败则整个索引失败。
pub(crate) async fn doc_index(
    http: &StorageHttp,
    cache: &DocIndexCache,
    entry_uuid: &str,
) -> Result<Arc<DocIndex>, KbError> {
    let key = (http.context_id().await?, entry_uuid.to_string());
    if let Some(index) = cache.get(&key) {
        return Ok(index);
    }
    let index = Arc::new(build(http, entry_uuid).await?);
    cache.put(key, index.clone());
    Ok(index)
}

/// 全部可见入口的索引；单个入口失败时按空表处理，后面的入口覆盖前面的同名键。
pub(crate) async fn all_doc_index(
    http: &StorageHttp,
    cache: &DocIndexCache,
) -> Result<DocIndex, KbError> {
    let folders = api::list_folders(http).await?;
    let parts = join_all(
        folders
            .iter()
            .map(|folder| doc_index(http, cache, &folder.uuid)),
    )
    .await;
    let mut merged = DocIndex::new();
    for part in parts.into_iter().flatten() {
        merged.extend(
            part.iter()
                .map(|(uuid, owner)| (uuid.clone(), owner.clone())),
        );
    }
    Ok(merged)
}
