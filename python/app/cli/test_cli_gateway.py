"""``/secure/cli/index`` 客户端：请求体与跨进程夹具一致、解析宽进、宿主不可用与失败时不出值。"""

from __future__ import annotations

import json
import unittest
from pathlib import Path
from typing import Any

from app.cli import gateway as gateway_module
from app.cli.constants import CLI_INDEX_CACHE_TTL_SECONDS, CLI_INDEX_TIMEOUT_SECONDS, ROUTE_CLI_INDEX
from app.cli.errors import LOCAL_CLI_DETECT_FAILED, LOCAL_CLI_NOT_FOUND
from app.cli.gateway import CliGateway, CliIndexTool, cli_gateway, index_request, parse_index, set_gateway_for_tests

DESKTOP_ROOT = Path(__file__).resolve().parents[3]
FIXTURE = DESKTOP_ROOT / "src-tauri" / "tests" / "fixtures" / "cli_index_request_samples.json"


def _fixture() -> dict[str, Any]:
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


class _Host:
    """记录请求的假宿主；*replies* 依次返回，元素是异常时抛出。"""

    def __init__(self, *replies: Any) -> None:
        self.replies = list(replies)
        self.calls: list[tuple[str, dict[str, Any], float]] = []

    async def post(self, route: str, payload: dict[str, Any], timeout: float) -> Any:
        self.calls.append((route, payload, timeout))
        reply = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
        if isinstance(reply, Exception):
            raise reply
        return reply


class CliGatewayContractTests(unittest.IsolatedAsyncioTestCase):
    async def test_request_body_matches_the_fixture_sample(self) -> None:
        sample = next(s for s in _fixture()["index"] if s["case"] == "with_thread")
        host = _Host({"tools": []})
        await CliGateway(post=host.post).index(sample["body"]["thread_id"])
        self.assertEqual(host.calls, [(ROUTE_CLI_INDEX, sample["body"], CLI_INDEX_TIMEOUT_SECONDS)])
        self.assertEqual(index_request("t1"), sample["body"])

    async def test_host_response_sample_parses_with_invocation(self) -> None:
        tools = parse_index(_fixture()["index_response"])
        self.assertEqual(
            tools,
            [
                CliIndexTool("gh", "GitHub CLI", ("GH_TOKEN",), "gh", "C:\\Tools\\gh\\gh.exe"),
                CliIndexTool("say", "", (), "npx --yes --ignore-scripts cowsay@1.6.0"),
            ],
        )
        self.assertEqual(tools[1].path if tools else None, "", "npx entries carry no path")

    def test_error_codes_match_the_host(self) -> None:
        self.assertEqual(LOCAL_CLI_NOT_FOUND, "LOCAL_CLI_NOT_FOUND")
        self.assertEqual(LOCAL_CLI_DETECT_FAILED, "LOCAL_CLI_DETECT_FAILED")


class CliGatewayTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.addCleanup(set_gateway_for_tests, None)

    def test_parse_is_lenient_and_drops_nameless_items(self) -> None:
        data = {
            "tools": [
                {"name": " gh ", "summary": 3, "secret_env_names": ["GH_TOKEN", 1, ""], "extra": True},
                {"summary": "no name"},
                "junk",
            ],
            "generation": 2,
        }
        self.assertEqual(parse_index(data), [CliIndexTool("gh", "", ("GH_TOKEN",), "gh")])
        self.assertEqual(parse_index({"tools": []}), [])
        for bad in (None, [], {"tools": {}}, {"items": []}):
            self.assertIsNone(parse_index(bad))

    async def test_no_host_port_means_unavailable_without_a_request(self) -> None:
        gateway = CliGateway("http://127.0.0.1:0")
        self.assertFalse(gateway.available)
        self.assertIsNone(await gateway.index("t1"))
        self.assertFalse(CliGateway("").available)
        self.assertTrue(CliGateway("http://127.0.0.1:4100").available)

    async def test_failure_returns_none_or_the_last_good_result(self) -> None:
        host = _Host(ConnectionError("down"))
        gateway = CliGateway(post=host.post)
        self.assertIsNone(await gateway.index("t1"))
        good = {"tools": [{"name": "gh"}]}
        host.replies = [good, ConnectionError("down")]
        gateway = CliGateway(post=host.post)
        first = await gateway.index("t1")
        gateway._cache["t1"] = (gateway._cache["t1"][0] - CLI_INDEX_CACHE_TTL_SECONDS - 1, first)
        self.assertEqual(await gateway.index("t1"), first)

    async def test_unrecognised_response_is_none(self) -> None:
        self.assertIsNone(await CliGateway(post=_Host({"oops": 1}).post).index("t1"))

    async def test_cache_avoids_a_second_request_within_ttl(self) -> None:
        host = _Host({"tools": [{"name": "gh"}]})
        gateway = CliGateway(post=host.post)
        await gateway.index("t1")
        await gateway.index("t1")
        self.assertEqual(len(host.calls), 1)
        await gateway.index("t2")
        self.assertEqual(len(host.calls), 2)

    def test_accessor_uses_the_override_then_the_configured_host(self) -> None:
        fake = CliGateway(post=_Host({"tools": []}).post)
        set_gateway_for_tests(fake)
        self.assertIs(cli_gateway(), fake)
        set_gateway_for_tests(None)
        self.assertIsInstance(cli_gateway(), CliGateway)
        self.assertIsNot(cli_gateway(), fake)
        self.assertIs(cli_gateway(), gateway_module._default_gateway)


if __name__ == "__main__":
    unittest.main()
