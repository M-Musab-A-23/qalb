"""Unit tests for the QALB Python edge processor."""
from __future__ import annotations

import json
import math
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import numpy as np
import pytest

from ml_client import create_ml_infer_fn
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

    def test_boot_id_change_resets_seq_without_warning(self, caplog) -> None:
        buf = PatientBuffer(patient_id="P-0042", max_samples=360)
        buf.append(np.ones(90), seq=10, boot_id="boot-a")
        with caplog.at_level("WARNING", logger="qalb.edge"):
            buf.append(np.ones(90), seq=0, boot_id="boot-b")
        assert buf.boot_id == "boot-b"
        assert buf.last_seq == 0
        assert buf.total_received == 180
        assert not any("non-monotonic" in rec.message for rec in caplog.records)

    def test_consecutive_clean_batches_increment_t0_s(self) -> None:
        published: list[tuple[str, dict]] = []
        processor = EdgeProcessor(
            publish_fn=lambda t, p: published.append((t, json.loads(p))),
            min_filter_samples=270,
        )
        processor.process_message(_make_payload(seq=0))
        processor.process_message(_make_payload(seq=1))
        out2 = processor.process_message(_make_payload(seq=2))
        out3 = processor.process_message(_make_payload(seq=3))
        assert out2 is not None and out3 is not None
        assert out2["stream_id"] == out3["stream_id"]
        assert math.isclose(out2["t0_s"], 180 / 360.0, abs_tol=1e-4)
        assert math.isclose(out3["t0_s"] - out2["t0_s"], 90 / 360.0, abs_tol=1e-4)


class TestMultipleDevicesSamePatient:
    """Two devices claiming one patient keep separate buffers and seq/boot state."""

    def test_interleaved_batches_do_not_mix(self) -> None:
        published: list[tuple[str, dict]] = []
        processor = EdgeProcessor(
            publish_fn=lambda t, p: published.append((t, json.loads(p))),
            min_filter_samples=270,
        )

        for seq in range(4):
            processor.process_message(_make_payload(device_id="ESP32-01", seq=seq, samples=[1.0] * 90))
            processor.process_message(_make_payload(device_id="ESP32-02", seq=seq, samples=[2.0] * 90))

        assert set(processor.buffers) == {("ESP32-01", "P-0042"), ("ESP32-02", "P-0042")}
        buf_a = processor.buffers[("ESP32-01", "P-0042")]
        buf_b = processor.buffers[("ESP32-02", "P-0042")]
        assert buf_a.device_id == "ESP32-01" and buf_b.device_id == "ESP32-02"
        assert buf_a.total_received == buf_b.total_received == 360
        assert buf_a.last_seq == buf_b.last_seq == 3
        assert buf_a.stream_id != buf_b.stream_id
        assert np.all(processor.get_inference_window("P-0042", device_id="ESP32-01") == 1.0)
        assert np.all(processor.get_inference_window("P-0042", device_id="ESP32-02") == 2.0)

        # Each device's t0_s advances on its own timeline, not the combined one.
        by_device: dict[str, list[dict]] = {}
        for _topic, payload in published:
            by_device.setdefault(payload["device_id"], []).append(payload)
        for device_id, payloads in by_device.items():
            assert [p["t0_s"] for p in payloads] == [180 / 360.0, 270 / 360.0], device_id
            assert len({p["stream_id"] for p in payloads}) == 1

    def test_interleaving_reports_no_false_sequence_problems(self, caplog) -> None:
        processor = EdgeProcessor(publish_fn=lambda _t, _p: None)
        with caplog.at_level("WARNING", logger="qalb.edge"):
            for seq in range(3):
                processor.process_message(_make_payload(device_id="ESP32-01", seq=seq))
                processor.process_message(_make_payload(device_id="ESP32-02", seq=seq + 100))
        assert not any(
            "non-monotonic" in rec.message or "sequence gap" in rec.message for rec in caplog.records
        )

    def test_boot_tracking_is_per_device(self) -> None:
        processor = EdgeProcessor(publish_fn=lambda _t, _p: None)
        payload = json.loads(_make_payload(device_id="ESP32-01", seq=10))
        payload["boot_id"] = "boot-a"
        processor.process_message(json.dumps(payload))
        payload_b = json.loads(_make_payload(device_id="ESP32-02", seq=5))
        payload_b["boot_id"] = "boot-x"
        processor.process_message(json.dumps(payload_b))

        # Device 1 reboots; device 2's boot id and seq are untouched.
        payload["boot_id"] = "boot-b"
        payload["seq"] = 0
        processor.process_message(json.dumps(payload))

        buf_a = processor.buffers[("ESP32-01", "P-0042")]
        buf_b = processor.buffers[("ESP32-02", "P-0042")]
        assert (buf_a.boot_id, buf_a.last_seq) == ("boot-b", 0)
        assert (buf_b.boot_id, buf_b.last_seq) == ("boot-x", 5)

    def test_ml_windows_come_from_one_device_only(self) -> None:
        windows: list[np.ndarray] = []

        def fake_infer(window: np.ndarray, _fs: float) -> dict:
            windows.append(window.copy())
            return {"beats": [], "alerts": []}

        processor = EdgeProcessor(
            publish_fn=lambda _t, _p: None,
            ml_infer_fn=fake_infer,
            min_ml_seconds=1.0,
            clock_fn=lambda: 0.0,
        )
        for seq in range(4):
            processor.process_message(_make_payload(device_id="ESP32-01", seq=seq, samples=[1.0] * 90))
            processor.process_message(_make_payload(device_id="ESP32-02", seq=seq, samples=[2.0] * 90))

        # One window per device (the throttle is per device too), never mixed.
        assert len(windows) == 2
        assert {float(w[0]) for w in windows} == {1.0, 2.0}
        assert all(len(set(w.tolist())) == 1 for w in windows)

    def test_inference_window_needs_device_when_patient_has_several(self) -> None:
        processor = EdgeProcessor(publish_fn=lambda _t, _p: None)
        processor.process_message(_make_payload(device_id="ESP32-01", seq=0))
        assert len(processor.get_inference_window("P-0042")) == 90
        processor.process_message(_make_payload(device_id="ESP32-02", seq=0))
        with pytest.raises(ValueError):
            processor.get_inference_window("P-0042")
        assert len(processor.get_inference_window("P-0042", device_id="ESP32-02")) == 90
        assert len(processor.get_inference_window("P-9999")) == 0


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


class TestLiveMlInference:
    def test_waits_for_min_ml_seconds_then_throttles_and_publishes(self) -> None:
        published: list[tuple[str, dict]] = []
        infer_calls: list[tuple[int, float]] = []
        now = [0.0]

        def fake_infer(window: np.ndarray, fs: float) -> dict:
            infer_calls.append((len(window), fs))
            return {
                "model": {"name": "boosting_cnn_ensemble", "version": "2.0"},
                "rhythm": {"n_beats": 4, "mean_hr_bpm": 72.0, "rhythm": "regular", "class_counts": {"N": 4}},
                "quality": {"score": 0.92},
                "beats": [{"sample": 180, "time_s": 0.5, "class": "N", "confidence": 0.99}],
                "alerts": [],
                "warnings": [],
                "disclaimer": "prototype",
            }

        processor = EdgeProcessor(
            publish_fn=lambda t, p: published.append((t, json.loads(p))),
            ml_infer_fn=fake_infer,
            ml_interval_seconds=2.0,
            min_ml_seconds=4.0,
            clock_fn=lambda: now[0],
        )

        # 15 batches * 90 samples = 1350 < 1440 (4 s @ 360 Hz): no ML inference yet.
        for seq in range(15):
            now[0] = seq * 0.25
            processor.process_message(_make_payload(seq=seq))
        assert len(infer_calls) == 0

        # 16th batch reaches 1440 samples -> triggers ML inference + ml/results publish.
        now[0] = 4.0
        processor.process_message(_make_payload(seq=15))
        assert infer_calls == [(1440, 360.0)]

        ml_msgs = [p for t, p in published if t == "qalb/patient/P-0042/ml/results"]
        assert len(ml_msgs) == 1
        assert ml_msgs[0]["rhythm"]["mean_hr_bpm"] == 72.0
        assert ml_msgs[0]["quality"]["score"] == 0.92
        assert ml_msgs[0]["beats"][0]["class"] == "N"

        # Next packet at +0.5 s (< 2.0 s interval) is throttled.
        now[0] = 4.5
        processor.process_message(_make_payload(seq=16))
        assert len(infer_calls) == 1

        # Packet at +2.0 s triggers second inference.
        now[0] = 6.0
        processor.process_message(_make_payload(seq=17))
        assert len(infer_calls) == 2

    def test_deduplicates_overlapping_beats_and_alert_cooldown(self) -> None:
        published: list[tuple[str, dict]] = []
        now = [0.0]
        call_idx = [0]

        def fake_infer(_window: np.ndarray, _fs: float) -> dict:
            idx = call_idx[0]
            call_idx[0] += 1
            # Second window shifts by 360 samples (1 s); sample 1000 in window 0 == sample 640 in window 1.
            beats = (
                [{"sample": 500, "time_s": 1.389, "class": "N", "confidence": 0.95},
                 {"sample": 1000, "time_s": 2.778, "class": "V", "confidence": 0.91}]
                if idx == 0
                else [{"sample": 640, "time_s": 1.778, "class": "V", "confidence": 0.91},
                      {"sample": 1200, "time_s": 3.333, "class": "N", "confidence": 0.96}]
            )
            return {
                "rhythm": {"n_beats": 2, "mean_hr_bpm": 80.0, "rhythm": "irregular"},
                "quality": {"score": 0.88},
                "beats": beats,
                "alerts": [{"type": "ventricular_run", "severity": "high", "confidence": 0.91, "message": "VT run"}],
                "warnings": [],
                "disclaimer": "prototype",
            }

        processor = EdgeProcessor(
            publish_fn=lambda t, p: published.append((t, json.loads(p))),
            buffer_seconds=1.0,
            ml_infer_fn=fake_infer,
            ml_interval_seconds=2.0,
            min_ml_seconds=1.0,
            ml_window_seconds=1.0,
            ml_alert_cooldown_seconds=10.0,
            clock_fn=lambda: now[0],
        )

        # Feed 4 batches (360 samples = 1.0 s) -> triggers window 0 at total_received=360.
        for seq in range(4):
            now[0] = 4.0
            processor.process_message(_make_payload(seq=seq))

        # Feed 4 more batches (360 samples); advance clock past 2 s interval only on seq=7 -> total_received=720.
        for seq in range(4, 8):
            now[0] = 6.0 if seq == 7 else 4.5
            processor.process_message(_make_payload(seq=seq))

        # Feed 4 more batches; advance clock past 10 s alert cooldown only on seq=11 -> total_received=1080.
        for seq in range(8, 12):
            now[0] = 15.0 if seq == 11 else 6.5
            processor.process_message(_make_payload(seq=seq))

        ml_msgs = [p for t, p in published if t == "qalb/patient/P-0042/ml/results"]
        assert len(ml_msgs) == 3

        # Window 0 emits beats 500, 1000 and alert.
        assert [b["sample"] for b in ml_msgs[0]["beats"]] == [500, 1000]
        assert len(ml_msgs[0]["alerts"]) == 1

        # Window 1 skips overlapping beat at abs sample 1000 (360 + 640), emits 1560 (360 + 1200),
        # and suppresses repeated ventricular_run alert within 10 s cooldown.
        assert [b["sample"] for b in ml_msgs[1]["beats"]] == [1560]
        assert ml_msgs[1]["alerts"] == []

        # Window 2 is past the 10 s cooldown, so alert is emitted again.
        assert len(ml_msgs[2]["alerts"]) == 1

    def test_ml_exception_does_not_block_clean_ecg_publish(self) -> None:
        published: list[tuple[str, dict]] = []

        def failing_infer(_window: np.ndarray, _fs: float) -> dict:
            raise RuntimeError("ML down")

        processor = EdgeProcessor(
            publish_fn=lambda t, p: published.append((t, json.loads(p))),
            ml_infer_fn=failing_infer,
            min_ml_seconds=0.5,
        )

        for seq in range(4):
            out = processor.process_message(_make_payload(seq=seq))
        assert out is not None
        assert any(t == "qalb/patient/P-0042/ecg/clean" for t, _ in published)
        assert not any(t == "qalb/patient/P-0042/ml/results" for t, _ in published)

    def test_create_ml_infer_fn_posts_json_samples(self) -> None:
        received: list[dict] = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                received.append({"path": self.path, "body": body})
                resp = json.dumps({"rhythm": {"mean_hr_bpm": 70.0}, "beats": [], "alerts": []}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(resp)))
                self.end_headers()
                self.wfile.write(resp)

            def log_message(self, format: str, *args) -> None:  # noqa: A002
                return

        server = HTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            port = server.server_address[1]
            infer = create_ml_infer_fn(f"http://127.0.0.1:{port}")
            out = infer(np.array([0.1, 0.2, 0.3]), 360.0)
            assert out["rhythm"]["mean_hr_bpm"] == 70.0
            assert len(received) == 1
            assert received[0]["path"] == "/analyze-samples"
            assert received[0]["body"] == {"fs": 360.0, "samples": [0.1, 0.2, 0.3]}
        finally:
            server.shutdown()
            server.server_close()
