"""知识库读动作：list / search / outline / read（接入方案 §4.2）。

结果是给模型看的文本：结构化列表用 JSON，正文用「头信息 + 原文」，便于模型直接引用。
"""

from __future__ import annotations

import json
from typing import Any

from app.knowledge.client import StorageClient, page_items
from app.knowledge.constants import (
    KB_CONTAINER_NAME,
    LIBRARY_FILTER_PAGE_SIZE,
    LIBRARY_MAX_PAGES,
    LIST_DEFAULT_PAGE_SIZE,
    NODE_TYPE_SECTION,
    OBJECT_KIND_DOC,
    OBJECT_KIND_FOLDER,
    OP_OUTLINE,
    OP_SEARCH,
    OP_SEARCH_BLOCKS,
    OP_TEXT_PACK,
    PAGE_MIN,
    PAGE_SIZE_MAX,
    READ_MAX_CHARS,
    SEARCH_DEFAULT_PAGE_SIZE,
    TEXT_PACK_MAX_OBJECTS,
)
from app.knowledge.errors import KnowledgeError, KnowledgeErrorCode
from app.knowledge.search_results import index_note, paging, snippet
from app.knowledge.section_select import SelectedSection, section_fields, section_request, select_section
from app.knowledge.structure import assemble_library, list_sections, section_char_span
from app.knowledge.validation import require_query, require_uuid
from app.knowledge.versions import ReadVersion, read_versions

NO_CONTAINER_NOTE = f"该入口下还没有「{KB_CONTAINER_NAME}」容器目录，暂无文本知识库。"
EMPTY_SEARCH_HINT = "没有命中。检索按中文分词、多个词之间是「且」关系：请换同义词、减少词数或拆成单个词再搜。"
FILTERED_EMPTY_HINT = (
    "本页在该知识库里没有命中，但其他知识库还有更多结果：可以用 next_page 继续翻页，或去掉 library_uuid 再搜。"
)
LIBRARY_FILTER_NOTE = (
    "服务端暂不支持按知识库检索，已在本页结果里按 library_uuid 过滤：*_total 是全部知识库的命中数，只能作上限参考；"
    "*_has_more 为 true 时下一页仍可能有本库的命中。"
)
BATCH_READ_NOTE = "整库通读不记录版本；要修改某篇文档，先用 object_uuid 单篇 read。"
FOLDER_NOT_DOCUMENT = "这是知识库目录，请用 list 查看其中的文档"
OFFSET_OUT_OF_RANGE = "offset={offset} 超出{scope}长度 {total}，有效范围 0～{last}"
WINDOW_SCOPE_FULL = "全文"
WINDOW_SCOPE_SECTION = "章节"
OUTLINE_READ_HINT = (
    "用 read 的 section_index=<index> 读取某一节（含其下级标题）；index 0 是第一个标题之前的导语。"
    "同名章节只能用 section_index 区分。"
)
OUTLINE_EMPTY_NOTE = "文档是空的，没有章节。"
FILE_OUTLINE_NOTE = "上传文件的章节来自服务端索引，没有 index；按章节读取请用 section 标题，或直接 read 全文。"


def _dump(value: object) -> str:
    return json.dumps(value, ensure_ascii=False)


def _page(value: object) -> int:
    return value if isinstance(value, int) and value >= PAGE_MIN else PAGE_MIN


def _can_update(item: dict[str, Any]) -> bool:
    capabilities = item.get("capabilities")
    return bool(isinstance(capabilities, dict) and capabilities.get("can_update"))


def _can_create(item: dict[str, Any]) -> bool:
    capabilities = item.get("capabilities")
    return bool(isinstance(capabilities, dict) and capabilities.get("can_upload"))


async def _container(client: StorageClient, entry_uuid: str) -> dict[str, Any] | None:
    data = await client.list_objects(
        entry_uuid, page=PAGE_MIN, page_size=PAGE_SIZE_MAX, object_kind=OBJECT_KIND_FOLDER, name=KB_CONTAINER_NAME
    )
    return next((item for item in page_items(data) if item.get("name") == KB_CONTAINER_NAME), None)


async def list_libraries(client: StorageClient) -> str:
    """可见入口 → 「文本知识库」容器 → 知识库目录。"""
    entries: list[dict[str, Any]] = []
    for folder in await client.list_folders():
        entry: dict[str, Any] = {"entry": folder.get("name"), "scope": folder.get("folder_scope")}
        container = await _container(client, str(folder.get("uuid") or ""))
        if container is None:
            entry["note"] = NO_CONTAINER_NOTE
        else:
            data = await client.list_objects(
                str(container.get("uuid") or ""),
                page=PAGE_MIN,
                page_size=PAGE_SIZE_MAX,
                object_kind=OBJECT_KIND_FOLDER,
            )
            entry["container_uuid"] = container.get("uuid")
            entry["can_create_library"] = _can_create(container)
            entry["libraries"] = [
                {"library_uuid": item.get("uuid"), "name": item.get("name"), "can_create_doc": _can_create(item)}
                for item in page_items(data)
            ]
        entries.append(entry)
    return _dump({"entries": entries})


async def list_documents(client: StorageClient, library_uuid: str, page: object) -> str:
    library = require_uuid(library_uuid, "library_uuid")
    data = await client.list_objects(library, page=_page(page), page_size=LIST_DEFAULT_PAGE_SIZE)
    documents = [
        {
            "object_uuid": item.get("uuid"),
            "name": item.get("name"),
            "kind": item.get("object_kind"),
            "editable": item.get("object_kind") == OBJECT_KIND_DOC and _can_update(item),
            "updated_at": item.get("updated_at"),
            **index_note(item),
        }
        for item in page_items(data)
        if not item.get("is_dir")
    ]
    return _dump({"library_uuid": library, "page": _page(page), "total": data.get("total"), "documents": documents})


async def _library_children(client: StorageClient, library: str) -> list[dict[str, Any]]:
    """知识库下一层的全部对象（逐页取，最多 ``LIBRARY_MAX_PAGES`` 页）。"""
    children: list[dict[str, Any]] = []
    for page in range(PAGE_MIN, PAGE_MIN + LIBRARY_MAX_PAGES):
        data = await client.list_objects(library, page=page, page_size=LIBRARY_FILTER_PAGE_SIZE)
        items = page_items(data)
        children.extend(items)
        total = data.get("total")
        if len(items) < LIBRARY_FILTER_PAGE_SIZE or (isinstance(total, int) and len(children) >= total):
            break
    return children


async def _library_doc_uuids(client: StorageClient, library: str) -> set[str]:
    return {str(item.get("uuid") or "").lower() for item in await _library_children(client, library)}


async def search(client: StorageClient, query: object, library_uuid: object, page: object) -> str:
    """文档命中（op=search）+ 段落命中（op=search_blocks），各带 total / has_more。

    指定知识库时按 parent_uuid 在本页内过滤（B5 过渡），total 只能作上限参考（total_is_estimate）。
    """
    q = require_query(query)
    library = require_uuid(library_uuid, "library_uuid") if library_uuid else None
    current = _page(page)
    body = {"q": q, "page": current, "page_size": SEARCH_DEFAULT_PAGE_SIZE}
    doc_data = await client.documents({"op": OP_SEARCH, **body})
    block_data = await client.documents({"op": OP_SEARCH_BLOCKS, **body})
    documents, blocks = page_items(doc_data), page_items(block_data)
    doc_paging = paging(doc_data, current, len(documents))
    block_paging = paging(block_data, current, len(blocks))
    if library:
        allowed = await _library_doc_uuids(client, library)
        documents = [item for item in documents if str(item.get("object_uuid") or "").lower() in allowed]
        blocks = [item for item in blocks if str(item.get("object_uuid") or "").lower() in allowed]
    has_more = doc_paging.has_more or block_paging.has_more
    result: dict[str, Any] = {
        "query": q,
        "page": current,
        "documents_total": doc_paging.total,
        "documents_has_more": doc_paging.has_more,
        "sections_total": block_paging.total,
        "sections_has_more": block_paging.has_more,
        "documents": [
            {
                "object_uuid": item.get("object_uuid"),
                "name": item.get("name"),
                "kind": item.get("object_kind"),
                "library_uuid": item.get("parent_uuid"),
                "index_status": item.get("index_status"),
                "snippet": snippet(item.get("highlight"), from_highlight=True),
                **index_note(item),
            }
            for item in documents
        ],
        "sections": [
            {
                "object_uuid": item.get("object_uuid"),
                "document": item.get("object_name"),
                "heading_path": item.get("heading_path"),
                "snippet": snippet(
                    item.get("highlight") or item.get("content_text"), from_highlight=bool(item.get("highlight"))
                ),
            }
            for item in blocks
        ],
    }
    if has_more:
        result["next_page"] = current + 1
    if library:
        result["total_is_estimate"] = True
        result["note"] = LIBRARY_FILTER_NOTE
    if not documents and not blocks:
        result["hint"] = FILTERED_EMPTY_HINT if has_more else EMPTY_SEARCH_HINT
    return _dump(result)


async def _document_meta(client: StorageClient, target: str) -> dict[str, Any]:
    """单篇对象的元数据；传成知识库目录时提示改用 list（目录没有正文和章节）。"""
    meta = await client.get_object(target)
    if meta.get("object_kind") == OBJECT_KIND_FOLDER or meta.get("is_dir"):
        raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, FOLDER_NOT_DOCUMENT)
    return meta


async def outline(client: StorageClient, object_uuid: object) -> str:
    """章节结构。原生文档从原文本地解析，index 与 read 的 section_index 同源；上传文件沿用服务端 outline。"""
    target = require_uuid(object_uuid, "object_uuid")
    meta = await _document_meta(client, target)
    result: dict[str, Any] = {"object_uuid": target, "name": meta.get("name"), "updated_at": meta.get("updated_at")}
    if meta.get("object_kind") != OBJECT_KIND_DOC:
        data = await client.documents({"op": OP_OUTLINE, "object_uuid": target})
        result["sections"] = [
            {"title": item.get("title"), "depth": item.get("depth"), "heading_path": item.get("heading_path")}
            for item in page_items(data)
            if item.get("node_type") == NODE_TYPE_SECTION
        ]
        result["note"] = FILE_OUTLINE_NOTE
        return _dump(result)
    sections = list_sections(await client.read_original(target))
    result["sections"] = [
        {"index": item.index, "title": item.title, "level": item.level, "heading_path": list(item.heading_path)}
        for item in sections
    ]
    result["hint"] = OUTLINE_READ_HINT if sections else OUTLINE_EMPTY_NOTE
    return _dump(result)


def _window(text: str, offset: object, scope: str = WINDOW_SCOPE_FULL) -> tuple[str, int, int]:
    total = len(text)
    start = offset if isinstance(offset, int) and offset > 0 and total > 0 else 0
    if total and start >= total:
        detail = OFFSET_OUT_OF_RANGE.format(offset=start, scope=scope, total=total, last=total - 1)
        raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, detail)
    chunk = text[start : start + READ_MAX_CHARS]
    return chunk, start, start + len(chunk)


def _read_header(fields: dict[str, Any], total: int, start: int, end: int) -> str:
    parts = [f"{key}={value}" for key, value in fields.items() if value not in (None, "")]
    parts.append(f"chars={start}-{end}/{total}")
    if end < total:
        parts.append(f"more=true（用 offset={end} 续读）")
    return "[knowledge.read] " + " ".join(parts) + "\n---\n"


def _section_window(content: str, selected: SelectedSection, start: int, end: int) -> tuple[int, int] | None:
    """按章节读到的 ``[start, end)`` 折算成原文区间；章节文本与原文对不上（如 CRLF）时不计。"""
    base, limit = section_char_span(content, selected.section)
    if start == 0 and end >= len(selected.text):
        return base, limit
    if content[base + start : base + end] != selected.text[start:end]:
        return None
    return base + start, min(base + end, limit)


async def read_document(
    client: StorageClient,
    thread_id: str,
    object_uuid: object,
    section: object,
    offset: object,
    section_index: object = None,
) -> str:
    """单篇原文，可用 section 标题或 section_index（outline 的编号）只取一节。

    记录本次读到的原文区间（按章节读时折算成章节在原文里的位置），累积覆盖全文后才允许 update。
    顺序不能颠倒（接口文档 §5.2）：先取元数据里的 `content_updated_at`，再读正文。反过来可能拿旧正文配新版本，
    提交时不报冲突而覆盖他人修改；先取版本则最坏是新正文配旧版本，提交时被判过期。
    """
    target = require_uuid(object_uuid, "object_uuid")
    request = section_request(section, section_index)
    meta = await _document_meta(client, target)
    content = await client.read_original(target)
    updated_at = str(meta.get("updated_at") or "")
    name = str(meta.get("name") or "")
    selected = select_section(content, request) if request is not None else None
    text = content if selected is None else selected.text
    chunk, start, end = _window(text, offset, WINDOW_SCOPE_FULL if selected is None else WINDOW_SCOPE_SECTION)
    if meta.get("object_kind") == OBJECT_KIND_DOC:
        span = (start, end) if selected is None else _section_window(content, selected, start, end)
        if span is not None:
            read_versions().record_window(thread_id, target, ReadVersion.from_meta(meta, name, content), *span)
    fields = {
        "object_uuid": target,
        "name": name,
        "kind": meta.get("object_kind"),
        "updated_at": updated_at,
        **section_fields(selected),
        "editable": meta.get("object_kind") == OBJECT_KIND_DOC and _can_update(meta),
    }
    return _read_header(fields, len(text), start, end) + chunk


async def read_library(client: StorageClient, library_uuid: object, offset: object) -> str:
    """整库通读：`# 知识库名` + 每篇 `## 文档名` + 正文（text_pack 批量取，B6 未定前正文可能是去格式文本）。"""
    library = require_uuid(library_uuid, "library_uuid")
    meta = await client.get_object(library)
    docs = [item for item in await _library_children(client, library) if item.get("object_kind") == OBJECT_KIND_DOC]
    bodies: dict[str, str] = {}
    for start in range(0, len(docs), TEXT_PACK_MAX_OBJECTS):
        batch = [str(item.get("uuid") or "") for item in docs[start : start + TEXT_PACK_MAX_OBJECTS]]
        packed = await client.documents({"op": OP_TEXT_PACK, "object_uuids": batch})
        for item in page_items(packed):
            bodies[str(item.get("object_uuid") or "").lower()] = str(item.get("content_text") or "")
    assembled = assemble_library(
        str(meta.get("name") or ""),
        [(str(item.get("name") or ""), bodies.get(str(item.get("uuid") or "").lower(), "")) for item in docs],
    )
    chunk, begin, end = _window(assembled, offset)
    fields = {"library_uuid": library, "documents": len(docs), "note": BATCH_READ_NOTE}
    return _read_header(fields, len(assembled), begin, end) + chunk
