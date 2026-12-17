"""自研工具与模型外壳 vs 黄金样本（去 LangGraph 阶段3 录自 langchain_core 1.7，删包后不再重录）。

- ``tool_invoke.json``：合成工具（``testing/golden_tools.py``，换成自研 ToolKit）的 schema 与 ``ainvoke`` 结果 / 异常、
  config 注入、ContextVar 不外泄；
- ``tool_schemas.json``：生产工具面每个工具发给模型的 schema。录制之后被别的分支改过的工具（转换输入指纹变了）、
  新增或删掉的工具记为跳过并列出名字，不算失败；
- ``proxy_model.json``：``BackendProxyChatModel`` 挂 ``ScriptedDab`` 回放的流分片、聚合消息、请求体。录制早于 2-4 的
  ``model_bus``，之后只按 LC 1.7.4 的规则手改过 id：分片 id 由 model_bus 先写，收尾分片仍是 LC 的 run id。
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from app.primitives.testing.golden_tools import PROBE, PROBE_OUTER, build_tools
from app.primitives.testing.native_goldens import (
    EXPECT,
    case_ids,
    decode_case_value,
    encode,
    error_record,
    jsonable,
    load_golden,
    native_kit,
    roundtrip,
    tool_record,
)
from app.primitives.testing.tool_surfaces import build_surfaces, expand_records

_INVOKE = load_golden("tool_invoke")
_MODEL = load_golden("proxy_model")


@pytest.fixture(scope="module")
def native_tools() -> dict[str, Any]:
    return build_tools(native_kit())


@pytest.mark.parametrize("expected", _INVOKE["schemas"], ids=case_ids(_INVOKE["schemas"]))
def test_synthetic_tool_schema_matches_golden(native_tools: dict[str, Any], expected: dict[str, Any]) -> None:
    assert roundtrip(tool_record(native_tools[expected["name"]])) == expected


async def _invoke(tools: dict[str, Any], case: dict[str, Any]) -> dict[str, Any]:
    token = PROBE.set(PROBE_OUTER)
    try:
        result = await tools[case["tool"]].ainvoke(case["input"], config=case["config"])
        record: dict[str, Any] = {"result": jsonable(result), "result_type": type(result).__name__}
    except Exception as exc:  # noqa: BLE001 — 比的就是异常
        record = error_record(exc)
    record["probe_after"] = PROBE.get()
    PROBE.reset(token)
    return record


@pytest.mark.parametrize("case", _INVOKE["invoke"], ids=case_ids(_INVOKE["invoke"]))
def test_tool_invoke_matches_golden(native_tools: dict[str, Any], case: dict[str, Any]) -> None:
    assert roundtrip(asyncio.run(_invoke(native_tools, case))) == case[EXPECT]


def test_production_tool_schemas_match_golden() -> None:
    surfaces = build_surfaces()
    expected_surfaces = expand_records(load_golden("tool_schemas")["surfaces"])
    skipped: list[str] = []
    mismatched: list[str] = []
    for surface, items in surfaces.items():
        expected_by_name = {record["name"]: record for record in expected_surfaces.get(surface, [])}
        actual_names = {item.name for item in items}
        skipped += [f"{surface}/{name}(已删)" for name in expected_by_name if name not in actual_names]
        for item in items:
            expected = expected_by_name.get(item.name)
            actual = roundtrip(tool_record(item))
            if expected is None or expected["fingerprint"] != actual["fingerprint"]:
                skipped.append(f"{surface}/{item.name}" + ("(新增)" if expected is None else "(已改)"))
            elif actual != expected:
                mismatched.append(f"{surface}/{item.name}")
    if skipped:
        print("录制后有变化、跳过比对的工具：" + "、".join(skipped))  # noqa: T201 — -ra / -s 下给人看
    assert not mismatched, "schema 与黄金样本不一致：" + "、".join(mismatched)


async def _model_case(case: dict[str, Any], model_key: str) -> dict[str, Any]:
    from app.agent.runtime.testing.recorders import Normalizer
    from app.agent.runtime.testing.scripted_dab import DabTurn, ScriptedDab
    from app.llm.proxy.model import BackendProxyChatModel

    dab = ScriptedDab([DabTurn(events=case["events"]), DabTurn(events=case["events"])])
    model: Any = BackendProxyChatModel(model_key=model_key, streaming=True)
    if case["bind_echo"]:
        model = model.bind_tools([build_tools(native_kit())["echo"]])
    history = decode_case_value(case["history"])
    normalizer = Normalizer()
    expect: dict[str, Any] = {}
    with dab.installed():
        try:
            expect["astream"] = [encode(chunk) async for chunk in model.astream(history)]
        except Exception as exc:  # noqa: BLE001
            expect["astream_error"] = error_record(exc)
        try:
            expect["ainvoke"] = encode(await model.ainvoke(history))
        except Exception as exc:  # noqa: BLE001
            expect["ainvoke_error"] = error_record(exc)
    expect["wire"] = [{"path": call.path, "body": call.json()} for call in dab.calls]
    return normalizer.value(expect)


@pytest.mark.parametrize("case", _MODEL["cases"], ids=case_ids(_MODEL["cases"]))
def test_proxy_model_matches_golden(case: dict[str, Any]) -> None:
    assert roundtrip(asyncio.run(_model_case(case, _MODEL["model_key"]))) == case[EXPECT]
