"""Unit tests for the QALB Python edge processor."""
from __future__ import annotations

import json
import math

import numpy as np
import pytest

from processor import (
    MIN_FILTER_SAMPLES,
    EdgeProcessor,
    MessageValidationError,
    PatientBuffer,
    parse_ecg_message,
)


def _make_payload(
    *,
    patient_id: str = "P-0042",
    device_id: str = "ESP32-01",
    ts: int = 1730000000123,
    fs: float = 360,
    seq: int = 0,
    samples: list[float] | None = None,
) -> str:
    if samples is None:
        t = np.arange(90) / 360.0
        samples = [round(float(x), 4) for x in (np.sin(2 * np.pi * 1.2 * t) + 0.5)]
    return json.dumps({
        "patient_id": patient_id,
        "device_id": device_id,
        "ts": ts,
        "fs": fs,
        "seq": seq,
        "samples": samples,
    })


class TestMessageValidation:
    def test_valid_message(self) -> None:
        msg = parse_ecg_message(_make_payload(seq=4, samples=[0.1, -0.2, 0.3]))
        assert msg.patient_id == "P-0042"
        assert msg.device_id == "ESP32-01"
        assert msg.fs == 360.0
        assert msg.seq == 4
        assert np.allclose(msg.samples, [0.1, -0.2, 0.3])

    @pytest.mark.parametrize(
        "raw",
        [
            b"not-json",
            "[]",
            json.dumps({"device_id": "ESP32-01", "fs": 360, "seq": 0, "samples": [0.1]}),
            json.dumps({"patient_id": "", "device_id": "ESP32-01", "fs": 360, "seq": 0, "samples": [0.1]}),
            json.dumps({"patient_id": "P-0042", "device_id": " ", "fs": 360, "seq": 0, "samples": [0.1]}),
            json.dumps({"patient_id": "P-0042", "device_id": "ESP32-01", "fs": 10, "seq": 0, "samples": [0.1]}),
            json.dumps({"patient_id": "P-0042", "device_id": "ESP32-01", "fs": 360, "seq": -1, "samples": [0.1]}),
            json.dumps({"patient_id": "P-0042", "device_id": "ESP32-01", "fs": 360, "seq": True, "samples": [0.1]}),
            json.dumps({"patient_id": "P-0042", "device_id": "ESP32-01", "fs": 360, "seq": 0, "samples": []}),
            json.dumps({"patient_id": "P-0042", "device_id": "ESP32-01", "fs": 360, "seq": 0, "samples": ["bad"]}),
        ],
    )
    def test_invalid_messages_raise(self, raw: bytes | str) -> None:
        with pytest.raises(MessageValidationError):
            parse_ecg_message(raw)

    def test_non_finite_sample_raises(self) -> None:
        msg = json.dumps({
            "patient_id": "P-0042",
            "device_id": "ESP32-01",
            "fs": 360,
            "seq": 0,
            "samples": [0.1, math.nan],
        })
        with pytest.raises(MessageValidationError):
            parse_ecg_message(msg)


class TestBuffering:
    def test_rolling_buffer_maxlen_and_inference_window(self) -> None:
        buf = PatientBuffer(patient_id="P-0042", max_samples=360)
        dropped_0 = buf.append(np.ones(200), seq=0)
        dropped_1 = buf.append(np.full(200, 2.0), seq=3)  # gap of 2

        assert dropped_0 == 0
        assert dropped_1 == 2
        assert len(buf.samples_360) == 360
        window = buf.raw_window()
        assert len(window) == 360
        assert np.all(window[-200:] == 2.0)
        assert np.all(window[:160] == 1.0)


class TestEdgeProcessing:
    def test_priming_then_clean_120hz_publish(self) -> None:
        published: list[tuple[str, dict]] = []

        def fake_publish(topic: str, payload: str) -> None:
            published.append((topic, json.loads(payload)))

        processor = EdgeProcessor(publish_fn=fake_publish, buffer_seconds=10.0)

        # First two 90-sample batches (180 < MIN_FILTER_SAMPLES=270) prime the buffer.
        assert processor.process_message(_make_payload(seq=0)) is None
        assert processor.process_message(_make_payload(seq=1)) is None
        assert len(published) == 0

        # Third batch reaches 270 samples -> cleans and publishes 30 samples @ 120 Hz.
        out = processor.process_message(_make_payload(seq=2))
        assert out is not None
        assert len(published) == 1

        topic, payload = published[0]
        assert topic == "qalb/patient/P-0042/ecg/clean"
        assert payload["patient_id"] == "P-0042"
        assert payload["device_id"] == "ESP32-01"
        assert payload["fs"] == 120
        assert payload["seq"] == 2
        assert len(payload["samples"]) == 30
        assert all(math.isfinite(v) for v in payload["samples"])

        # Original 360 Hz samples remain available for future ML inference.
        raw_360 = processor.get_inference_window("P-0042")
        assert len(raw_360) == 270
        assert MIN_FILTER_SAMPLES == 270

    def test_baseline_drift_removed_and_resampling_from_other_fs(self) -> None:
        published: list[tuple[str, dict]] = []
        processor = EdgeProcessor(
            publish_fn=lambda t, p: published.append((t, json.loads(p))),
            min_filter_samples=270,
        )

        # Send 1.0 s @ 180 Hz with a large +5.0 DC offset -> resampled to 360 Hz (360 samples).
        t = np.arange(180) / 180.0
        sig = 5.0 + np.sin(2 * np.pi * 2.0 * t)
        out = processor.process_message(
            _make_payload(fs=180, seq=0, samples=[round(float(v), 4) for v in sig])
        )
        assert out is not None
        assert out["fs"] == 120
        assert len(out["samples"]) == 120
        # DC offset of +5.0 should be removed by clean_signal.
        assert abs(float(np.mean(out["samples"]))) < 0.5
        assert len(processor.get_inference_window("P-0042")) == 360
