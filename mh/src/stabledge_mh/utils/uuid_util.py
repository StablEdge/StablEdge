# Provide UUID generation utilities
import secrets
import uuid
from datetime import datetime

# Shortest random tail :func:`new_timestamped_id` accepts: its ids are used as
# unguessable handles (ASR task ids), so the tail must not be brute-forceable.
TIMESTAMPED_ID_MIN_RANDOM_LENGTH = 16


def new_uuid() -> str:
    """
    Generate a new random UUID without hyphens.

    :return: 32-character lowercase hex string.
    """
    return uuid.uuid4().hex


def new_random_token(*, alphabet: str, length: int) -> str:
    """
    Generate ``length`` characters drawn from ``alphabet`` with ``secrets``.

    :param alphabet: characters to draw from.
    :param length: number of characters.
    :return: random token such as ``a1b2``.
    """
    return "".join(secrets.choice(alphabet) for _ in range(length))


def new_timestamped_id(prefix: str, *, alphabet: str, random_length: int) -> str:
    """
    Generate ``<prefix>_<yymmdd>_<HHMMSS>_<random>`` using local time.

    :param prefix: leading label, e.g. ``task``.
    :param alphabet: characters the random tail is drawn from.
    :param random_length: number of random characters in the tail, at least
        :data:`TIMESTAMPED_ID_MIN_RANDOM_LENGTH`; drawn with ``secrets``.
    :return: identifier such as ``task_251105_143012_a1b2c3d4e5f6g7h8``.
    :raises ValueError: ``random_length`` below the minimum or an alphabet of
        fewer than two characters.
    """
    if random_length < TIMESTAMPED_ID_MIN_RANDOM_LENGTH:
        raise ValueError(
            f"random_length must be at least {TIMESTAMPED_ID_MIN_RANDOM_LENGTH}, "
            f"got {random_length}"
        )
    if len(set(alphabet)) < 2:
        raise ValueError("alphabet must contain at least two distinct characters")
    timestamp = datetime.now().strftime("%y%m%d_%H%M%S")
    random_part = new_random_token(alphabet=alphabet, length=random_length)
    return f"{prefix}_{timestamp}_{random_part}"
