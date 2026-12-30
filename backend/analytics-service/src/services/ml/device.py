"""Training-device helpers for ML models.

The service should train faster on GPU-capable machines, but it must remain
portable on ordinary CPU-only developer boxes and production workers. These
helpers map ``ML_TRAIN_DEVICE`` to ordered fallback candidates; the library
constructor parameters for one candidate belong to the module trainer that
builds the estimator.
"""

from __future__ import annotations

from shared.domain.analytics import MLTrainDevice
from src.core.config import settings

__all__ = (
    "MLTrainDevice",
    "xgboost_devices",
)


def _configured_device() -> str:
    return str(getattr(settings, "ml_train_device", "auto") or "auto").lower()


def _fallback_enabled() -> bool:
    return bool(getattr(settings, "ml_gpu_fallback", True))


def xgboost_devices() -> tuple[MLTrainDevice, ...]:
    """Return XGBoost device candidates in the order they should be tried."""
    configured = _configured_device()
    fallback = _fallback_enabled()
    if configured == "cpu":
        return ("cpu",)
    # XGBoost's modern GPU backend is CUDA; ``gpu`` is an alias of it.
    return ("cuda", "cpu") if fallback else ("cuda",)
