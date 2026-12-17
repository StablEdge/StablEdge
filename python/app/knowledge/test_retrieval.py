"""retrieve 动作：参数校验（本地拒绝不发请求）、结果精简、降级说明、服务端 422 的分流（接口文档 §5.1 op=retrieve）。"""

from __future__ import annotations

import json

import pytest

from app.credentials.testing import installed_lease
from app.knowledge.client import StorageClient
from app.knowledge.fake_storage import BACKEND_URL, DOC_UUID, LIBRARY_UUID, FakeStorage
from app.knowledge.retrieval import build_retrieve_payload
from app.knowledge.service import run_action

TOKEN = "sk-knowledge-retrieve-token"
THREAD = "thread-kb-retrieve"
MODEL_UUID = "9" * 32
HIT = {
    "chunk_uuid": "c" * 32,
    "content_text": "一线城市住宿标准为每晚 600 元。",
    "context_header": "差旅管理办法 / 第三章 住宿标准",
    "highlight": "<mark>住宿</mark>",
    "score": 0.0325,
    "keyword_rank": 1,
    "vector_rank": 2,
    "citation": {
        "object_uuid": DOC_UUID,
        "object_name": "差旅管理办法",
        "scope": "company",
        "folder_uuid": LIBRARY_UUID,
        "heading_path": ["第三章 住宿标准"],
        "logical_path": "x",
        "node_uuids": ["n" * 32],
        "block_ids": [],
        "line_start": 12,
        "line_end": 20,
        "source_sha256": "s" * 64,
    },
}


@pytest.fixture(autouse=True)
def _lease():
    with installed_lease(agent_backend_url="https://dab.test", token=TOKEN, backend_url=BACKEND_URL):
        yield


async def _run(fake: FakeStorage, **args) -> str:
    async with fake.client() as http:
        return await run_action("retrieve", args, THREAD, client=StorageClient(http))


def _sent(fake: FakeStorage) -> dict:
    (request,) = fake.requests
    return json.loads(request.content)


@pytest.mark.asyncio
async def test_retrieve_returns_trimmed_items_with_citation() -> None:
    fake = FakeStorage(retrieve_data={"items": [HIT], "mode_used": "hybrid", "degraded_reason": None})
    result = json.loads(await _run(fake, query="住宿标准", library_uuid=LIBRARY_UUID))
    assert _sent(fake) == {
        "op": "retrieve",
        "q": "住宿标准",
        "top_k": 10,
        "mode": "hybrid",
        "folder_uuid": LIBRARY_UUID,
    }
    assert result["mode_used"] == "hybrid" and result["degraded_reason"] is None and "note" not in result
    (item,) = result["items"]
    assert item == {
        "content_text": HIT["content_text"],
        "context_header": HIT["context_header"],
        "score": HIT["score"],
        "citation": {
            "object_uuid": DOC_UUID,
            "object_name": "差旅管理办法",
            "heading_path": ["第三章 住宿标准"],
            "line_start": 12,
            "line_end": 20,
        },
    }
    text = json.dumps(result)
    for transient in ("chunk_uuid", "node_uuids", "source_sha256", "highlight"):
        assert transient not in text


@pytest.mark.asyncio
async def test_retrieve_explains_degradation() -> None:
    data = {"items": [HIT], "mode_used": "keyword", "degraded_reason": "embedding_not_configured"}
    result = json.loads(await _run(FakeStorage(retrieve_data=data), query="住宿"))
    assert result["mode_used"] == "keyword"
    assert result["degraded_reason"] == "embedding_not_configured"
    assert "降级为关键词检索" in result["note"] and "未配置可用的向量模型" in result["note"]
    unknown = {"items": [], "mode_used": "keyword", "degraded_reason": "something_new"}
    other = json.loads(await _run(FakeStorage(retrieve_data=unknown), query="住宿"))
    assert "降级为关键词检索" in other["note"]


@pytest.mark.asyncio
async def test_retrieve_empty_suggests_search() -> None:
    result = json.loads(await _run(FakeStorage(), query="不存在"))
    assert result["items"] == [] and "search" in result["hint"]


@pytest.mark.asyncio
async def test_retrieve_rejects_two_scopes_locally() -> None:
    fake = FakeStorage()
    result = await _run(fake, query="住宿", library_uuid=LIBRARY_UUID, object_uuid=DOC_UUID)
    assert "KNOWLEDGE_INVALID_ARGUMENT" in result and "至多" in result
    assert not fake.requests


@pytest.mark.asyncio
@pytest.mark.parametrize("top_k", [0, 51, -1, "5", True])
async def test_retrieve_rejects_top_k_out_of_range(top_k: object) -> None:
    fake = FakeStorage()
    result = await _run(fake, query="住宿", top_k=top_k)
    assert "KNOWLEDGE_INVALID_ARGUMENT" in result and "top_k" in result
    assert not fake.requests


@pytest.mark.asyncio
async def test_retrieve_rejects_bad_query_and_mode() -> None:
    fake = FakeStorage()
    assert "KNOWLEDGE_INVALID_ARGUMENT" in await _run(fake, query="")
    assert "KNOWLEDGE_INVALID_ARGUMENT" in await _run(fake, query="x" * 101)
    assert "KNOWLEDGE_INVALID_ARGUMENT" in await _run(fake, query="住宿", mode="semantic")
    assert not fake.requests


def test_payload_boundaries_and_optional_fields() -> None:
    low = build_retrieve_payload({"query": "q", "top_k": 1, "mode": "vector", "object_uuid": DOC_UUID.upper()})
    assert low == {"op": "retrieve", "q": "q", "top_k": 1, "mode": "vector", "object_uuid": DOC_UUID}
    high = build_retrieve_payload({"query": "q", "top_k": 50, "mode": "keyword", "embedding_model_uuid": MODEL_UUID})
    assert high["top_k"] == 50 and high["embedding_model_uuid"] == MODEL_UUID and "folder_uuid" not in high


@pytest.mark.asyncio
async def test_retrieve_backend_422_maps_to_invalid_argument() -> None:
    fake = FakeStorage(forced_status={"POST /documents": (422, None)})
    result = await _run(fake, query="住宿", embedding_model_uuid=MODEL_UUID)
    assert "KNOWLEDGE_INVALID_ARGUMENT" in result and "secret detail" not in result
    assert "KNOWLEDGE_RETRIEVE_UNSUPPORTED" not in result
    assert _sent(fake)["embedding_model_uuid"] == MODEL_UUID


@pytest.mark.asyncio
@pytest.mark.parametrize("forced", [(422, None), (200, 422), (400, 422)])
async def test_retrieve_422_without_model_means_unsupported(forced: tuple[int, int | None]) -> None:
    fake = FakeStorage(forced_status={"POST /documents": forced})
    result = await _run(fake, query="住宿", library_uuid=LIBRARY_UUID)
    assert result.startswith("Error: KNOWLEDGE_RETRIEVE_UNSUPPORTED")
    assert "改用 search" in result and "不要换参数重试 retrieve" in result
    assert result.endswith("(retryable=false)") and "secret detail" not in result
    assert "embedding_model_uuid" not in _sent(fake)


@pytest.mark.asyncio
async def test_retrieve_envelope_422_with_model_stays_invalid_argument() -> None:
    fake = FakeStorage(forced_status={"POST /documents": (200, 422)})
    result = await _run(fake, query="住宿", embedding_model_uuid=MODEL_UUID)
    assert result.startswith("Error: KNOWLEDGE_INVALID_ARGUMENT") and result.endswith("(retryable=false)")


@pytest.mark.asyncio
async def test_retrieve_other_failures_are_not_rewritten() -> None:
    fake = FakeStorage(forced_status={"POST /documents": (503, None)})
    result = await _run(fake, query="住宿")
    assert result.startswith("Error: KNOWLEDGE_UNAVAILABLE")


@pytest.mark.asyncio
@pytest.mark.parametrize("forced", [(422, None), (200, 422)])
@pytest.mark.parametrize(
    ("action", "args"),
    [("search", {"query": "旧段落"}), ("outline", {"object_uuid": DOC_UUID}), ("read", {"object_uuid": DOC_UUID})],
)
async def test_non_retrieve_422_stays_invalid_argument(
    action: str, args: dict[str, object], forced: tuple[int, int | None]
) -> None:
    fake = FakeStorage(forced_status={"POST /documents": forced, f"GET /{DOC_UUID}": forced})
    async with fake.client() as http:
        result = await run_action(action, args, THREAD, client=StorageClient(http))
    assert result.startswith("Error: KNOWLEDGE_INVALID_ARGUMENT")
    assert "KNOWLEDGE_RETRIEVE_UNSUPPORTED" not in result
