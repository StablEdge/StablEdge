"""Authenticated request identity used by company-scoped LLM routes."""

from dataclasses import dataclass


@dataclass(frozen=True, slots=True)
class RequestPrincipal:
    service_id: str | None = None
    company_uuid: str | None = None
    authenticated: bool = False

    @classmethod
    def anonymous(cls) -> "RequestPrincipal":
        return cls()


__all__ = ["RequestPrincipal"]
