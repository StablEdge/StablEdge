"""宿主组合约束错误拆成结构化 JSON：``repo_required`` 的候选单独成字段。"""

from __future__ import annotations

import json
import unittest

from app.tools import delegate_host_errors as he


class HostErrorTests(unittest.TestCase):
    def test_candidates_become_a_list_field(self) -> None:
        payload = json.loads(he.error_json("repo_required", f'有多个仓库{he.CANDIDATES_MARKER}["a","b/c"]'))
        self.assertEqual(
            payload["error"], {"code": "repo_required", "message": "有多个仓库", "candidates": ["a", "b/c"]}
        )

    def test_malformed_or_missing_candidates_keep_the_message(self) -> None:
        for message in ("没有候选", f"坏了{he.CANDIDATES_MARKER}[oops", f"不是列表{he.CANDIDATES_MARKER}{{}}"):
            payload = json.loads(he.error_json("repo_required", message))
            self.assertEqual(payload["error"], {"code": "repo_required", "message": message})

    def test_only_known_codes_are_structured(self) -> None:
        for code in ("repo_required", "repo_invalid", "integration_base_mismatch", "integration_out_of_scope"):
            self.assertEqual(he.host_error(RuntimeError(f"{code}: 详情")), (code, "详情"))
        self.assertIsNone(he.host_error(RuntimeError("WORKTREE_GIT_FAILED: 坏了")))
        self.assertIsNone(he.known_error_json(RuntimeError("随便什么")))


if __name__ == "__main__":
    unittest.main()
