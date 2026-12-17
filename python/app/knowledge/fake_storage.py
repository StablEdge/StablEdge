"""测试用的 Storage 假后端（httpx MockTransport），只覆盖 `knowledge` 用到的端点。

不在生产路径上被引用；放在包内是为了让 knowledge 与工具层测试共用同一份假后端。
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

import httpx

ENTRY_UUID = "e" * 32
CONTAINER_UUID = "c" * 32
LIBRARY_UUID = "1" * 32
DOC_UUID = "d" * 32
HIDDEN_UUID = "f" * 32
NEW_DOC_UUID = "a" * 32
BACKEND_URL = "https://userbackend.test"
FIRST_VERSION = "2026-01-01T00:00:00+00:00"
_DEFAULT_PAGE_SIZE = 20
_VERSION_CONFLICT_CODE = 5502


def _ok(data: object) -> httpx.Response:
    return httpx.Response(200, json={"code": 0, "message": "ok", "data": data})


def _fail(status: int, code: int | None = None) -> httpx.Response:
    return httpx.Response(status, json={"code": code or status, "message": "secret detail from server", "data": None})


def _paged(items: list[dict[str, Any]], body: dict[str, Any]) -> dict[str, Any]:
    page = int(body.get("page", 1))
    size = int(body.get("page_size", _DEFAULT_PAGE_SIZE))
    start = (page - 1) * size
    return {"items": items[start : start + size], "total": len(items), "page": page, "page_size": size}


@dataclass
class FakeStorage:
    docs: dict[str, dict[str, Any]] = field(default_factory=dict)
    requests: list[httpx.Request] = field(default_factory=list)
    version_counter: int = 0
    forced_status: dict[str, tuple[int, int | None]] = field(default_factory=dict)
    highlight: str = "<mark>x</mark>"
    blocks: list[dict[str, Any]] = field(default_factory=list)
    #: 真实后端 update_content 的返回里 `updated_at` 为 null；打开后按同样口径返回。
    omit_update_timestamp: bool = False
    #: 模拟 GET 与 PATCH 之间另一端写入：下一次 PATCH 处理前先 bump。
    concurrent_write_before_patch: bool = False
    #: 模拟正文读取时另一端刚好写入：下一次 GET 正文先改正文并 bump（用来验证「先元数据后正文」）。
    concurrent_write_before_original: bool = False
    #: 模拟旧版后端：元数据与写接口都不下发 `content_updated_at`。
    omit_content_version: bool = False
    #: op=retrieve 的返回 `data`。
    retrieve_data: dict[str, Any] = field(
        default_factory=lambda: {"items": [], "mode_used": "hybrid", "degraded_reason": None}
    )
    #: op=text_pack 里不交付正文的对象：uuid → skipped reason（云盘 drive_read 用）。
    text_pack_skipped: dict[str, str] = field(default_factory=dict)
    #: GET /quota 的返回 `data`。
    quota_data: dict[str, Any] = field(default_factory=lambda: {"owner_type": "user", "quota_bytes": None})
    #: GET /favorites 的条目。
    favorite_items: list[dict[str, Any]] = field(default_factory=list)

    def __post_init__(self) -> None:
        seed_default_doc = not self.docs
        self.docs.setdefault(
            LIBRARY_UUID,
            {
                "uuid": LIBRARY_UUID,
                "name": "产品手册",
                "parent_uuid": CONTAINER_UUID,
                "object_kind": "folder",
                "is_dir": True,
                "updated_at": FIRST_VERSION,
                "content_updated_at": None,
                "content": "",
            },
        )
        if seed_default_doc:
            self.docs[DOC_UUID] = {
                "uuid": DOC_UUID,
                "name": "安装指南",
                "parent_uuid": LIBRARY_UUID,
                "object_kind": "doc",
                "is_dir": False,
                "updated_at": FIRST_VERSION,
                "content_updated_at": FIRST_VERSION,
                "content": "### 步骤\n\n旧段落\n\n### 卸载\n\n删除即可\n",
                "capabilities": {"can_update": True},
            }

    def _next_version(self) -> str:
        self.version_counter += 1
        return f"2026-02-{self.version_counter:02d}T00:00:00+00:00"

    def bump(self, object_uuid: str, *, content: bool = True) -> None:
        """模拟改动：刷新 updated_at；正文变化（默认）时一并推进 content_updated_at。"""
        version = self._next_version()
        self.docs[object_uuid]["updated_at"] = version
        if content and self.docs[object_uuid].get("object_kind") == "doc":
            self.docs[object_uuid]["content_updated_at"] = version

    def _public(self, doc: dict[str, Any]) -> dict[str, Any]:
        hidden = {"content", "content_updated_at"} if self.omit_content_version else {"content"}
        return {k: v for k, v in doc.items() if k not in hidden}

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(self.handle))

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path.removeprefix("/api/v1/storage")
        key = f"{request.method} {path}"
        if key in self.forced_status:
            return _fail(*self.forced_status[key])
        body = json.loads(request.content) if request.content else {}
        if key == "GET /folders":
            return _ok({"items": [{"uuid": ENTRY_UUID, "name": "个人知识库", "folder_scope": "user"}], "total": 1})
        if key == "GET /objects":
            return _ok(self._objects(request.url.params.get("parent_uuid", "")))
        if key == "GET ":
            doc = self.docs.get(request.url.params.get("object_uuid", ""))
            if doc is None:
                return _fail(404)
            if self.concurrent_write_before_original:
                self.concurrent_write_before_original = False
                doc["content"] = "### 他端写入\n"
                self.bump(doc["uuid"])
            content_type = doc.get("mime_type") or "text/markdown"
            return httpx.Response(200, text=doc["content"], headers={"content-type": content_type})
        if request.method == "GET" and len(path) == 33:
            doc = self.docs.get(path[1:])
            return _ok(self._public(doc)) if doc else _fail(404)
        if key == "POST /documents":
            return self._documents(body)
        if key == "PATCH /documents":
            return self._edit(body)
        if key == "POST ":
            return self._create(body)
        return self._drive(key, dict(request.url.params))

    def _drive(self, key: str, params: dict[str, Any]) -> httpx.Response:
        """云盘只读端点：§5.7 按文件名搜文件、§5.8 收藏、§5.10 容量。"""
        if key == "GET /search":
            name = params.get("name", "")
            hits = [self._public(d) for d in self.docs.values() if not d.get("is_dir") and name in d["name"]]
            return _ok(_paged(hits, params))
        if key == "GET /favorites":
            return _ok(_paged(self.favorite_items, params))
        if key == "GET /quota":
            return _ok(self.quota_data)
        return _fail(404)

    def _objects(self, parent: str) -> dict[str, Any]:
        if parent == ENTRY_UUID:
            items = [
                {"uuid": CONTAINER_UUID, "name": "文本知识库", "is_dir": True, "capabilities": {"can_upload": True}}
            ]
        elif parent == CONTAINER_UUID:
            items = [{"uuid": LIBRARY_UUID, "name": "产品手册", "is_dir": True, "capabilities": {"can_upload": True}}]
        else:
            items = [self._public(d) for d in self.docs.values() if d["parent_uuid"] == parent]
        return {"items": items, "total": len(items)}

    def _documents(self, body: dict[str, Any]) -> httpx.Response:
        op = body.get("op")
        if op == "search":
            hits = [d for d in self.docs.values() if body["q"] in d["content"]]
            items = [
                {
                    "object_uuid": d["uuid"],
                    "name": d["name"],
                    "parent_uuid": d["parent_uuid"],
                    "object_kind": d["object_kind"],
                    "index_truncated": bool(d.get("index_truncated")),
                    "highlight": self.highlight,
                }
                for d in hits
            ]
            return _ok(_paged(items, body))
        if op == "retrieve":
            if body.get("folder_uuid") and body.get("object_uuid"):
                return _fail(422)
            return _ok(self.retrieve_data)
        if op == "search_blocks":
            return _ok(_paged([b for b in self.blocks if body["q"] in str(b.get("content_text", ""))], body))
        if op == "outline":
            doc = self.docs.get(body["object_uuid"])
            items = [{"node_type": "section", "title": "步骤", "depth": 1, "heading_path": ["步骤"]}] if doc else []
            return _ok({"items": items, "total": len(items)})
        if op == "text_pack":
            items = [
                {"object_uuid": u, "content_text": self.docs[u]["content"]}
                for u in body["object_uuids"]
                if u in self.docs and u not in self.text_pack_skipped
            ]
            skipped = [
                {"object_uuid": u, "reason": self.text_pack_skipped.get(u, "not_visible")}
                for u in body["object_uuids"]
                if u not in self.docs or u in self.text_pack_skipped
            ]
            return _ok({"items": items, "skipped": skipped, "total_chars": 0, "truncated_by_limit": False})
        return _fail(422)

    def _edit(self, body: dict[str, Any]) -> httpx.Response:
        """按接口文档 §5.2：幂等优先于前提比对；update_content 比 content_updated_at，rename 比 updated_at。"""
        op = body.get("op")
        doc = self.docs.get(body.get("object_uuid", ""))
        if op not in ("update_content", "rename") and "expected_updated_at" in body:
            return _fail(422)
        allowed_kinds = ("doc", "folder") if op == "rename" else ("doc",)
        if doc is None or doc["object_kind"] not in allowed_kinds:
            return _fail(404)
        if op == "move":
            doc["parent_uuid"] = body["parent_uuid"]
            self.bump(doc["uuid"], content=False)
            return _ok(self._public(doc))
        if self.concurrent_write_before_patch:
            self.concurrent_write_before_patch = False
            doc["content"] = "### 他端写入\n"
            self.bump(doc["uuid"])
        unchanged = doc["content"] == body.get("content_md") if op == "update_content" else doc["name"] == body["name"]
        if unchanged:
            return _ok(self._public(doc))
        expected = body.get("expected_updated_at")
        current = doc["content_updated_at"] if op == "update_content" else doc["updated_at"]
        if expected is not None and expected != current:
            data = {"error": "STORAGE_VERSION_CONFLICT", "request_id": "r", "details": {}}
            message = "secret detail from server"
            return httpx.Response(409, json={"code": _VERSION_CONFLICT_CODE, "message": message, "data": data})
        if op == "update_content":
            doc["content"] = body["content_md"]
            self.bump(doc["uuid"])
        else:
            siblings = (d for d in self.docs.values() if d is not doc and d["parent_uuid"] == doc["parent_uuid"])
            if any(d["name"] == body["name"] for d in siblings):
                return _fail(409)
            doc["name"] = body["name"]
            self.bump(doc["uuid"], content=False)
        data = self._public(doc)
        if self.omit_update_timestamp and op == "update_content":
            data["updated_at"] = None
        return _ok(data)

    def _create(self, body: dict[str, Any]) -> httpx.Response:
        if any(d["name"] == body["name"] and d["parent_uuid"] == body["parent_uuid"] for d in self.docs.values()):
            return _fail(409)
        doc = {
            "uuid": NEW_DOC_UUID,
            "name": body["name"],
            "parent_uuid": body["parent_uuid"],
            "object_kind": "doc",
            "is_dir": False,
            "updated_at": FIRST_VERSION,
            "content_updated_at": FIRST_VERSION,
            "content": body.get("content_md", ""),
            "capabilities": {"can_update": True},
        }
        self.docs[NEW_DOC_UUID] = doc
        return _ok(self._public(doc))
