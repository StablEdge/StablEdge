"""stabledge_mh - the StablEdge Me model core, called in-process by the sidecar.

Public surface of the component (same names and signatures as the
signature-only stub). Importing this package loads only the standard library;
the core and its dependencies load in :meth:`MeCore.start`.
"""

from stabledge_mh._version import __version__
from stabledge_mh.lite.component.api import (
    CONFIG_REVISION_MISMATCH,
    CONFIG_REVISION_UNSUPPORTED,
    CallContext,
    ConfigResponse,
    CoreError,
    INVALID_CALL_CONTEXT,
    ME_CORE_BAD_RESPONSE,
    ME_CORE_DEADLINE_EXCEEDED,
    ME_CORE_NOT_READY,
    ME_CORE_START_FAILED,
    MeCore,
    RESERVED_ERROR_CODES,
    StartFailed,
    StartOk,
    StartReport,
    StreamEvent,
    UPSTREAM_ATTEMPTS_UNBOUNDED,
    UPSTREAM_ATTEMPT_LIMIT_REACHED,
    UPSTREAM_AUTH_EXT,
)

__all__ = [
    "CONFIG_REVISION_MISMATCH",
    "CONFIG_REVISION_UNSUPPORTED",
    "CallContext",
    "ConfigResponse",
    "CoreError",
    "INVALID_CALL_CONTEXT",
    "ME_CORE_BAD_RESPONSE",
    "ME_CORE_DEADLINE_EXCEEDED",
    "ME_CORE_NOT_READY",
    "ME_CORE_START_FAILED",
    "MeCore",
    "RESERVED_ERROR_CODES",
    "StartFailed",
    "StartOk",
    "StartReport",
    "StreamEvent",
    "UPSTREAM_ATTEMPTS_UNBOUNDED",
    "UPSTREAM_ATTEMPT_LIMIT_REACHED",
    "UPSTREAM_AUTH_EXT",
    "__version__",
]
