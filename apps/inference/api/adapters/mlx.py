"""MLX Decision is only installed in the optional Apple Silicon runtime."""

import logging

from schemas.decisions import DecisionInput

logger = logging.getLogger("uvicorn.error")


class InvalidDecision(ValueError):
    pass


class DecisionFailure(Exception):
    pass


def load_model(path):
    import mlx_decision

    if not path.is_dir():
        raise FileNotFoundError("Missing local checkpoint")
    return mlx_decision.load(path, max_image_pixels=512 * 512)


def predict(model, body: DecisionInput):
    from mlx_decision import DecisionError

    try:
        result = model.decide(body.state, body.questions, images=body.images)
    except DecisionError as error:
        raise InvalidDecision("Invalid decision input") from error
    except Exception as error:
        logger.error("Decision failed: %s", type(error).__name__)
        raise DecisionFailure("Decision inference failed") from error
    if result.truncated:
        raise InvalidDecision("Decision input was truncated")
    return result.to_wire()
