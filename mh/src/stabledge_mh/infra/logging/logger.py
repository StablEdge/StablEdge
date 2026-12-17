# Initialize and get project logger
import logging


def get_logger(name: str = "model_hub") -> logging.Logger:
    """
    Return a named logger, attaching a default stream handler once per name.

    :param name: logger namespace (typically ``model_hub.<module>``).
    :return: configured ``logging.Logger`` instance.
    """
    logger = logging.getLogger(name)
    if logger.handlers:
        return logger

    logger.setLevel(logging.INFO)
    handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter("[%(asctime)s] [%(levelname)s] [%(name)s] %(message)s"))
    logger.addHandler(handler)
    return logger
