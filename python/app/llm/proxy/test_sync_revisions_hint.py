from __future__ import annotations

import unittest

from app.api.agent.stream_routes import _done_extras
from app.llm.proxy.context import (
    note_revisions,
    note_skill_catalog_revision,
    peek_revisions,
    peek_skill_catalog_revision,
    reset_llm_request_context,
    set_llm_request_context,
)


def _open():
    return set_llm_request_context(conversation_id="t", quota_request_id=None, cache_epoch=1, capability=False)


class SyncRevisionsHintTests(unittest.TestCase):
    def test_ignored_outside_a_request_context(self) -> None:
        note_revisions({"skill_catalog": 3})
        self.assertEqual(peek_revisions(), {})

    def test_keeps_per_domain_maximum_and_drops_invalid(self) -> None:
        tokens = _open()
        try:
            note_revisions({"skill_catalog": 3, "notifications": 10})
            note_revisions({"skill_catalog": 2, "notifications": 12, "quota": True, "seat": -1})
            note_revisions({"policy": "7", "": 4})
            note_revisions(["not", "a", "dict"])
            note_revisions(None)
            self.assertEqual(peek_revisions(), {"skill_catalog": 3, "notifications": 12})
        finally:
            reset_llm_request_context(tokens)

    def test_unified_and_legacy_fields_do_not_collide(self) -> None:
        tokens = _open()
        try:
            note_skill_catalog_revision(5)
            note_revisions({"skill_catalog": 8})
            self.assertEqual(peek_skill_catalog_revision(), 5)
            self.assertEqual(peek_revisions(), {"skill_catalog": 8})
            self.assertEqual(
                _done_extras(),
                {"skill_catalog_revision": 5, "revisions": {"skill_catalog": 8}},
            )
        finally:
            reset_llm_request_context(tokens)

    def test_done_extras_empty_without_hints(self) -> None:
        tokens = _open()
        try:
            self.assertEqual(_done_extras(), {})
        finally:
            reset_llm_request_context(tokens)


if __name__ == "__main__":
    unittest.main()
