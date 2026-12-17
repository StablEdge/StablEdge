"""Distribution (发行形态) switch: self-operated ``official`` vs. customer-deployed ``community``.

``MH_DISTRIBUTION`` selects which catalogue rows / routers a process exposes.
Business code never branches on a provider name for this: catalogue rows
(LLM runtimes, image providers) declare the distributions they ship in as
data (``distributions`` field), and the composition root filters on
:func:`current_distribution`.

* ``official`` (default): the self-operated deployment; everything as today.
* ``community``: the image shipped to customers; internal relays / gateways
  are hidden, video routes are not mounted, API docs are disabled.
* ``me``: the single-user local core shipped with StablEdge Me. It is not
  served by :mod:`app.main`; the composition root is :mod:`app.lite`
  (config file + SQLite + local files, no PostgreSQL / Redis / OSS). Rows
  declared ``official`` only are hidden exactly as in ``community``.
"""

from __future__ import annotations

DISTRIBUTION_ENV_NAME = "MH_DISTRIBUTION"
DISTRIBUTION_OFFICIAL = "official"
DISTRIBUTION_COMMUNITY = "community"
DISTRIBUTION_ME = "me"
DISTRIBUTIONS: frozenset[str] = frozenset(
    {DISTRIBUTION_OFFICIAL, DISTRIBUTION_COMMUNITY, DISTRIBUTION_ME}
)
DEFAULT_DISTRIBUTION = DISTRIBUTION_OFFICIAL

# Row-level availability presets for catalogue declarations.
DISTRIBUTIONS_ALL: frozenset[str] = DISTRIBUTIONS
DISTRIBUTIONS_OFFICIAL_ONLY: frozenset[str] = frozenset({DISTRIBUTION_OFFICIAL})
# Vendor-specific runtimes: the Me core reaches those services
# through the generic protocol types plus preset data instead.
DISTRIBUTIONS_SERVER: frozenset[str] = frozenset({DISTRIBUTION_OFFICIAL, DISTRIBUTION_COMMUNITY})


def normalize_distribution(raw: object) -> str:
    """Validate and normalise a raw ``MH_DISTRIBUTION`` value.

    :param raw: value from the environment / settings; ``None`` or blank
        falls back to :data:`DEFAULT_DISTRIBUTION`.
    :return: one of :data:`DISTRIBUTIONS`.
    :raises ValueError: on any other value, so a typo stops the process at
        startup instead of silently shipping the official surface.
    """
    if raw is None:
        return DEFAULT_DISTRIBUTION
    text = str(raw).strip().lower()
    if not text:
        return DEFAULT_DISTRIBUTION
    if text not in DISTRIBUTIONS:
        raise ValueError(
            f"{DISTRIBUTION_ENV_NAME} must be one of {sorted(DISTRIBUTIONS)}; got {raw!r}"
        )
    return text


def current_distribution() -> str:
    """Return the distribution of the running process (from cached settings)."""
    from stabledge_mh.config.settings import get_settings

    return get_settings().distribution


def is_community() -> bool:
    """Convenience predicate for composition-root decisions."""
    return current_distribution() == DISTRIBUTION_COMMUNITY


def is_me() -> bool:
    """True in the StablEdge Me local core (composition root :mod:`app.lite`)."""
    return current_distribution() == DISTRIBUTION_ME


def env_requests_me() -> bool:
    """True when the raw environment selects ``me``, read before settings load.

    :func:`app.config.settings.get_settings` uses it to skip the repository
    ``.env.<APP_ENV>`` file: the local core must never pick up server-side
    secrets or database URLs from a developer checkout.
    """
    import os

    return (os.getenv(DISTRIBUTION_ENV_NAME) or "").strip().lower() == DISTRIBUTION_ME


def available_in_current(distributions: frozenset[str]) -> bool:
    """True when a row declaring ``distributions`` ships in this process."""
    return current_distribution() in distributions
