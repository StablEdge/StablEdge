# HTTP middleware: request context (trace / request id).
from time import perf_counter

from fastapi import Request
from starlette.middleware.base import BaseHTTPMiddleware

from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.infra.logging.trace import new_request_id, new_trace_id

logger = get_logger("model_hub.api")


class RequestContextMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):  # type: ignore[override]
        """
        Attach trace and request identifiers, then log request lifecycle timing.

        :param request: incoming ASGI request whose ``state`` will hold ids.
        :param call_next: downstream ASGI callable for the rest of the stack.
        :return: the response from ``call_next``, after access logging.
        """
        request.state.trace_id = getattr(request.state, "trace_id", None) or new_trace_id()
        request.state.request_id = getattr(request.state, "request_id", None) or new_request_id()
        trace_id = request.state.trace_id
        request_id = request.state.request_id
        started_at = perf_counter()
        request.state.started_at = started_at
        logger.info(
            "request started method=%s path=%s trace_id=%s request_id=%s",
            request.method,
            request.url.path,
            trace_id,
            request_id,
        )
        try:
            response = await call_next(request)
        except Exception:
            elapsed_ms = (perf_counter() - started_at) * 1000
            logger.exception(
                "request failed method=%s path=%s trace_id=%s request_id=%s elapsed_ms=%.2f",
                request.method,
                request.url.path,
                trace_id,
                request_id,
                elapsed_ms,
            )
            raise

        elapsed_ms = (perf_counter() - started_at) * 1000
        logger.info(
            "request completed method=%s path=%s status=%s trace_id=%s request_id=%s elapsed_ms=%.2f",
            request.method,
            request.url.path,
            response.status_code,
            trace_id,
            request_id,
            elapsed_ms,
        )
        return response
