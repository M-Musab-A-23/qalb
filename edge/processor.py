"""Core ECG validation, buffering, and signal cleaning for the QALB edge layer.

Reuses ``qalb_ml.config`` and ``qalb_ml.preprocess`` directly so the edge
processor and ML pipeline share identical filtering and resampling behavior.
"""
from __future__ import annotations

import json
import logging
import math
import sys
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

import numpy as np

# Allow importing qalb_ml from the sibling ml/ directory when not installed as a package.
_ML_DIR = Path(__file__).resolve().parent.parent / "ml"
if _ML_DIR.is_dir() and str(_ML_DIR) not in sys.path:
    sys.path.insert(0, str(_ML_DIR))

from qalb_ml.config import FS  # noqa: E402
from qalb_ml.preprocess import clean_signal, resample  # noqa: E402

logger = logging.getLogger("qalb.edge")

WIRE_FS = 120
DEFAULT_BUFFER_SECONDS = 10.0
# Must exceed odd(0.6 * FS) = 217 so two-stage median baseline removal does not zero-pad.
MIN_FILTER_SAMPLES = 270
MIN_FS = 50.0
MAX_FS = 5000.0
DEFAULT_ML_INTERVAL_SECONDS = 2.0
DEFAULT_MIN_ML_SECONDS = 4.0
DEFAULT_ALERT_COOLDOWN_SECONDS = 10.0
BEAT_REFRACTORY_SAMPLES = int(round(0.15 * FS))


class MessageValidationError(ValueError):
    """Raised when an incoming MQTT ECG payload fails schema validation."""


@dataclass(frozen=True)
class EcgMessage:
    """Validated incoming ECG batch from a wearable/ESP32 device."""

    patient_id: str
    device_id: str
    ts: int
    fs: float
    seq: int
    samples: np.ndarray
    boot_id: str | None = None


def _is_real_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def parse_ecg_message(payload: bytes | str) -> EcgMessage:
    """Decode and validate a JSON ECG batch message."""
    try:
        text = payload.decode("utf-8") if isinstance(payload, (bytes, bytearray)) else payload
        data = json.loads(text)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise MessageValidationError(f"Invalid JSON payload: {exc}") from exc

    if not isinstance(data, dict):
        raise MessageValidationError("Payload must be a JSON object")

    patient_id = data.get("patient_id")
    if not isinstance(patient_id, str) or not patient_id.strip():
        raise MessageValidationError("Missing or invalid 'patient_id'")

    device_id = data.get("device_id")
    if not isinstance(device_id, str) or not device_id.strip():
        raise MessageValidationError("Missing or invalid 'device_id'")

    fs = data.get("fs")
    if not _is_real_number(fs) or not (MIN_FS <= float(fs) <= MAX_FS):
        raise MessageValidationError(f"Invalid 'fs': expected {MIN_FS}..{MAX_FS}, got {fs!r}")

    seq = data.get("seq")
    if not isinstance(seq, int) or isinstance(seq, bool) or seq < 0:
        raise MessageValidationError(f"Invalid 'seq': expected non-negative int, got {seq!r}")

    ts = data.get("ts")
    if ts is None:
        ts_val = int(time.time() * 1000)
    elif _is_real_number(ts) and float(ts) >= 0:
        ts_val = int(ts)
    else:
        raise MessageValidationError(f"Invalid 'ts': {ts!r}")

    raw_samples = data.get("samples")
    if not isinstance(raw_samples, list) or len(raw_samples) == 0:
        raise MessageValidationError("Missing or empty 'samples' array")

    for idx, val in enumerate(raw_samples):
        if not _is_real_number(val):
            raise MessageValidationError(f"Non-numeric or non-finite sample at index {idx}: {val!r}")

    raw_boot_id = data.get("boot_id")
    boot_id: str | None = None
    if raw_boot_id is not None:
        if isinstance(raw_boot_id, bool) or not isinstance(raw_boot_id, (int, str)):
            raise MessageValidationError(f"Invalid 'boot_id': {raw_boot_id!r}")
        boot_text = str(raw_boot_id).strip()
        if boot_text:
            boot_id = boot_text

    return EcgMessage(
        patient_id=patient_id.strip(),
        device_id=device_id.strip(),
        ts=ts_val,
        fs=float(fs),
        seq=seq,
        samples=np.asarray(raw_samples, dtype=np.float64),
        boot_id=boot_id,
    )


StreamKey = tuple[str, str]
"""(device_id, patient_id): one buffer per device per claimed patient."""


@dataclass
class PatientBuffer:
    """Rolling 360 Hz buffer for one device's stream for one patient.

    Buffers are keyed by (device_id, patient_id), so two devices that claim the
    same patient never mix their samples, sequence numbers or boot IDs.
    """

    patient_id: str
    device_id: str = ""
    max_samples: int = int(DEFAULT_BUFFER_SECONDS * FS)
    samples_360: deque[float] = field(init=False)
    last_seq: int | None = None
    total_received: int = 0
    stream_id: str = field(default_factory=lambda: uuid.uuid4().hex[:8])
    boot_id: str | None = None

    def __post_init__(self) -> None:
        self.samples_360 = deque(maxlen=self.max_samples)

    def append(self, batch_360: np.ndarray, seq: int, boot_id: str | None = None) -> int:
        """Append 360 Hz samples and return the number of skipped sequence numbers (if any)."""
        if boot_id is not None and self.boot_id is not None and boot_id != self.boot_id:
            logger.info(
                "[BUFFER] patient=%s device=%s rebooted (boot_id %s -> %s); resetting seq tracking",
                self.patient_id,
                self.device_id,
                self.boot_id,
                boot_id,
            )
            self.last_seq = None
        if boot_id is not None:
            self.boot_id = boot_id

        dropped = 0
        if self.last_seq is not None and seq > self.last_seq + 1:
            dropped = seq - self.last_seq - 1
            logger.warning(
                "[BUFFER] patient=%s device=%s sequence gap: expected %d, got %d (%d dropped)",
                self.patient_id,
                self.device_id,
                self.last_seq + 1,
                seq,
                dropped,
            )
        elif self.last_seq is not None and seq <= self.last_seq:
            logger.warning(
                "[BUFFER] patient=%s device=%s non-monotonic seq=%d (last=%d)",
                self.patient_id,
                self.device_id,
                seq,
                self.last_seq,
            )

        self.last_seq = seq
        self.samples_360.extend(float(x) for x in batch_360)
        self.total_received += len(batch_360)
        return dropped

    def raw_window(self, seconds: float | None = None) -> np.ndarray:
        """Return buffered raw 360 Hz samples (for future ML inference)."""
        arr = np.asarray(self.samples_360, dtype=np.float64)
        if seconds is not None:
            n = max(1, int(round(seconds * FS)))
            return arr[-n:]
        return arr


class EdgeProcessor:
    """Validates, buffers, filters, downsamples, and republishes ECG streams."""

    def __init__(
        self,
        publish_fn: Callable[[str, str], None],
        *,
        buffer_seconds: float = DEFAULT_BUFFER_SECONDS,
        min_filter_samples: int = MIN_FILTER_SAMPLES,
        wire_fs: int = WIRE_FS,
        ml_infer_fn: Callable[[np.ndarray, float], dict[str, Any]] | None = None,
        ml_interval_seconds: float = DEFAULT_ML_INTERVAL_SECONDS,
        min_ml_seconds: float = DEFAULT_MIN_ML_SECONDS,
        ml_window_seconds: float = DEFAULT_BUFFER_SECONDS,
        ml_alert_cooldown_seconds: float = DEFAULT_ALERT_COOLDOWN_SECONDS,
        clock_fn: Callable[[], float] = time.monotonic,
    ) -> None:
        self.publish_fn = publish_fn
        self.max_samples = int(round(buffer_seconds * FS))
        self.min_filter_samples = min_filter_samples
        self.wire_fs = wire_fs
        self.ml_infer_fn = ml_infer_fn
        self.ml_interval_seconds = ml_interval_seconds
        self.min_ml_samples = int(round(min_ml_seconds * FS))
        self.ml_window_seconds = ml_window_seconds
        self.ml_alert_cooldown_seconds = ml_alert_cooldown_seconds
        self.clock_fn = clock_fn
        # All per-stream state is keyed by (device_id, patient_id).
        self.buffers: dict[StreamKey, PatientBuffer] = {}
        self._last_ml_at: dict[StreamKey, float] = {}
        self._last_beat_sample: dict[StreamKey, int] = {}
        self._last_alert_at: dict[tuple[str, str, str], float] = {}

    def get_buffer(self, patient_id: str, device_id: str = "") -> PatientBuffer:
        key = (device_id, patient_id)
        buf = self.buffers.get(key)
        if buf is None:
            buf = PatientBuffer(patient_id=patient_id, device_id=device_id, max_samples=self.max_samples)
            self.buffers[key] = buf
            logger.info("[BUFFER] Created rolling buffer for patient=%s device=%s (max=%d samples @ %d Hz)",
                        patient_id, device_id, self.max_samples, FS)
        return buf

    def get_inference_window(
        self,
        patient_id: str,
        seconds: float = DEFAULT_BUFFER_SECONDS,
        *,
        device_id: str | None = None,
    ) -> np.ndarray:
        """Expose original 360 Hz buffered samples for future ML inference.

        With ``device_id`` the window comes from that device's buffer. Without
        it, the patient must have exactly one device stream (the usual case);
        with several, pass ``device_id`` to choose one.
        """
        if device_id is not None:
            buf = self.buffers.get((device_id, patient_id))
        else:
            matches = [b for (_dev, pid), b in self.buffers.items() if pid == patient_id]
            if len(matches) > 1:
                raise ValueError(
                    f"patient {patient_id!r} has {len(matches)} device streams; pass device_id"
                )
            buf = matches[0] if matches else None
        if buf is None:
            return np.empty(0, dtype=np.float64)
        return buf.raw_window(seconds=seconds)

    def process_message(self, payload: bytes | str) -> dict[str, Any] | None:
        """Validate, buffer, clean, downsample to 120 Hz, and publish if buffer is primed."""
        msg = parse_ecg_message(payload)

        # Normalize incoming stream to 360 Hz if device uses another sampling rate.
        batch_360 = resample(msg.samples, msg.fs, FS) if abs(msg.fs - FS) >= 1e-9 else msg.samples

        buf = self.get_buffer(msg.patient_id, msg.device_id)
        buf.append(batch_360, msg.seq, boot_id=msg.boot_id)
        batch_start = buf.total_received - len(batch_360)

        if len(buf.samples_360) < self.min_filter_samples:
            logger.info(
                "[BUFFER] Priming patient=%s device=%s (%d/%d samples)",
                msg.patient_id,
                msg.device_id,
                len(buf.samples_360),
                self.min_filter_samples,
            )
            return None

        raw_360 = buf.raw_window()
        clean_360 = clean_signal(raw_360, fs=FS)
        clean_wire = resample(clean_360, FS, self.wire_fs)

        n_wire_batch = max(1, int(round(len(batch_360) * self.wire_fs / FS)))
        out_samples = clean_wire[-n_wire_batch:]

        out_payload = {
            "patient_id": msg.patient_id,
            "device_id": msg.device_id,
            "ts": msg.ts,
            "fs": self.wire_fs,
            "seq": msg.seq,
            "boot_id": msg.boot_id if msg.boot_id is not None else "",
            "t0_s": round(batch_start / FS, 4),
            "stream_id": buf.stream_id,
            "samples": [round(float(v), 4) for v in out_samples],
        }
        topic = f"qalb/patient/{msg.patient_id}/ecg/clean"
        self.publish_fn(topic, json.dumps(out_payload))
        self._maybe_run_ml_inference(msg, buf)
        return out_payload

    def _maybe_run_ml_inference(
        self,
        msg: EcgMessage,
        buf: PatientBuffer,
    ) -> dict[str, Any] | None:
        """Periodically forward buffered 360 Hz windows to ML inference and publish results."""
        if self.ml_infer_fn is None or len(buf.samples_360) < self.min_ml_samples:
            return None

        stream = (msg.device_id, msg.patient_id)
        now = self.clock_fn()
        last_at = self._last_ml_at.get(stream)
        if last_at is not None and (now - last_at) < self.ml_interval_seconds:
            return None

        # Record attempt time first so a down ML service is not hammered on every 250 ms packet.
        self._last_ml_at[stream] = now
        window = buf.raw_window(seconds=self.ml_window_seconds)
        try:
            result = self.ml_infer_fn(window, float(FS))
        except Exception as exc:
            logger.warning("[ML] Inference failed for patient=%s: %s", msg.patient_id, exc)
            return None

        window_start_sample = buf.total_received - len(window)
        last_beat = self._last_beat_sample.get(stream, -(10**12))
        new_beats: list[dict[str, Any]] = []
        for beat in result.get("beats", []):
            abs_sample = window_start_sample + int(beat["sample"])
            if abs_sample <= last_beat + BEAT_REFRACTORY_SAMPLES:
                continue
            last_beat = abs_sample
            self._last_beat_sample[stream] = abs_sample
            new_beats.append({
                "sample": abs_sample,
                "time_s": round(abs_sample / FS, 3),
                "class": str(beat["class"]),
                "confidence": round(float(beat["confidence"]), 3),
            })

        deduped_alerts: list[dict[str, Any]] = []
        for alert in result.get("alerts", []):
            alert_type = str(alert.get("type", ""))
            key = (msg.device_id, msg.patient_id, alert_type)
            prev_alert_at = self._last_alert_at.get(key)
            if prev_alert_at is not None and (now - prev_alert_at) < self.ml_alert_cooldown_seconds:
                continue
            self._last_alert_at[key] = now
            deduped_alerts.append(alert)

        ml_payload = {
            "patient_id": msg.patient_id,
            "device_id": msg.device_id,
            "ts": msg.ts,
            "stream_id": buf.stream_id,
            "window_s": round(len(window) / FS, 3),
            "model": result.get("model"),
            "rhythm": result.get("rhythm", {}),
            "quality": result.get("quality", {}),
            "beats": new_beats,
            "alerts": deduped_alerts,
            "warnings": list(result.get("warnings", [])),
            "disclaimer": result.get("disclaimer", ""),
        }
        ml_topic = f"qalb/patient/{msg.patient_id}/ml/results"
        self.publish_fn(ml_topic, json.dumps(ml_payload))
        return ml_payload
