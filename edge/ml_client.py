"""HTTP client for forwarding buffered 360 Hz ECG windows to the QALB ML service."""
from __future__ import annotations

import json
import urllib.error
import urllib.request
from typing import Any, Callable

import numpy as np


def create_ml_infer_fn(
    ml_api_url: str,
    timeout: float = 5.0,
) -> Callable[[np.ndarray, float], dict[str, Any]]:
    """Return a callable that sends raw ECG samples to POST /analyze-samples."""
    endpoint = f"{ml_api_url.rstrip('/')}/analyze-samples"

    def infer(samples: np.ndarray, fs: float) -> dict[str, Any]:
        body = json.dumps({
            "fs": float(fs),
            "samples": [round(float(v), 6) for v in samples],
        }).encode("utf-8")
        req = urllib.request.Request(
            endpoint,
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8")
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")
            raise RuntimeError(f"ML service returned HTTP {exc.code}: {detail}") from exc
        except urllib.error.URLError as exc:
            raise RuntimeError(f"ML service unreachable at {endpoint}: {exc.reason}") from exc

        data = json.loads(raw)
        if not isinstance(data, dict):
            raise RuntimeError("Unexpected non-object response from ML service")
        return data

    return infer
