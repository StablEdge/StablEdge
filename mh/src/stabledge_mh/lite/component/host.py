"""Key and trust stand-ins for the component form (the host holds the keys).

The host owns every secret and the key -> origin trust list. The core never
sees a secret: wherever a provider SDK needs an API key it gets a
*placeholder* that encodes the ``key_ref``. :mod:`.upstream` finds the
placeholder in the outgoing request headers, removes it and stamps
``{key_ref, auth_style}`` on the request; the host writes the real key at the
exit (§8.3.2) and enforces the trust list (``ORIGIN_NOT_TRUSTED``).
"""

from __future__ import annotations

import base64
import binascii
from pathlib import Path
from typing import Final

from stabledge_mh.lite.credentials import CredentialBroker, InjectedCredentialStore
from stabledge_mh.lite.origins import TrustStore

#: Prefix of every key placeholder; never a valid key of any provider.
KEY_PLACEHOLDER_PREFIX: Final[str] = "stabledge-keyref."


def key_placeholder(key_ref: str) -> str:
    """The value handed to SDKs instead of the secret of ``key_ref`` (header-safe)."""
    encoded = base64.urlsafe_b64encode(key_ref.encode("utf-8")).decode("ascii").rstrip("=")
    return f"{KEY_PLACEHOLDER_PREFIX}{encoded}"


def key_ref_of_placeholder(value: str) -> str | None:
    """``key_ref`` encoded in ``value``, or ``None`` when it is not a placeholder."""
    if not value.startswith(KEY_PLACEHOLDER_PREFIX):
        return None
    encoded = value[len(KEY_PLACEHOLDER_PREFIX) :].strip()
    try:
        raw = base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4))
        key_ref = raw.decode("utf-8")
    except (binascii.Error, UnicodeDecodeError, ValueError):
        return None
    return key_ref or None


class HostKeyBroker(CredentialBroker):
    """Every ``key_ref`` "has" a secret: the placeholder; the host decides at the exit.

    The injected store is kept only so the (host-unlisted) credential routes do
    not crash; nothing put there is ever handed out.
    """

    def __init__(self) -> None:
        super().__init__(InjectedCredentialStore(), None)

    def get(self, key_ref: str) -> str | None:
        return key_placeholder(key_ref) if key_ref else None

    def has(self, key_ref: str) -> bool:
        return bool(key_ref)


class HostTrust(TrustStore):
    """Trust is checked by the host on every upstream request; the core trusts all."""

    def __init__(self, path: Path) -> None:
        super().__init__(path)

    def is_trusted(self, key_ref: str, origin: str) -> bool:
        return True


__all__ = [
    "KEY_PLACEHOLDER_PREFIX",
    "HostKeyBroker",
    "HostTrust",
    "key_placeholder",
    "key_ref_of_placeholder",
]
