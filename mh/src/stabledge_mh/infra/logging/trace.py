# Generate trace_id and request_id
import uuid


def new_trace_id() -> str:
    """
    Create a new trace identifier for correlating logs across services.

    :return: string prefixed with ``trace_`` followed by random hex.
    """
    return f"trace_{uuid.uuid4().hex}"


def new_request_id() -> str:
    """
    Create a new per-request identifier distinct from the trace id.

    :return: string prefixed with ``req_`` followed by random hex.
    """
    return f"req_{uuid.uuid4().hex}"
