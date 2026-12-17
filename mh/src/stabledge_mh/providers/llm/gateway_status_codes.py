"""Shared HTTP status-code groups reused by every LLM ``error_mapping`` module.

Each provider package keeps its own ``RETRYABLE_STATUS_CODES`` table (vendor
semantics differ for 4xx), but CDN / edge-gateway codes carry no vendor
meaning: they are emitted by the reverse proxy *in front of* the vendor or
relay, so they belong in one place and every adapter unions them in.

Cloudflare 52x (https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/):

* 520 Web server returns an unknown error
* 521 Web server is down
* 522 Connection timed out
* 523 Origin is unreachable
* 524 A timeout occurred (origin accepted the connection but did not answer
  within the proxy read timeout, 100 s on most plans)
* 525 SSL handshake failed
* 526 Invalid SSL certificate
* 527 Railgun / origin connection error

All of them describe a transient edge ↔ origin failure, the same class as
502 / 503 / 504, so they are retryable on another credential.
"""

from __future__ import annotations

CLOUDFLARE_GATEWAY_STATUS_CODES: frozenset[int] = frozenset(range(520, 528))
"""Cloudflare edge gateway codes 520–527 (inclusive)."""

__all__ = ["CLOUDFLARE_GATEWAY_STATUS_CODES"]
