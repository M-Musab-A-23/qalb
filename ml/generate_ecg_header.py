"""Generate ESP32-compatible ``firmware/include/ecg_sample.h`` from WFDB records.

Supports raw PhysioNet datasets stored in ``data/raw/mitdb`` (360 Hz) and
``data/raw/chfdb`` (250 Hz), resamples to 360 Hz via ``qalb_ml.preprocess``,
validates signal integrity and units (mV), and writes the ``PROGMEM`` array
expected by ``firmware/src/main.cpp``.

Examples::

    python ml/generate_ecg_header.py --list
    python ml/generate_ecg_header.py --dataset chfdb --record chf01 --start 60 --duration 10
    python ml/generate_ecg_header.py --dataset mitdb --record 233 --start 0 --duration 10
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Sequence

import numpy as np
import wfdb

_ML_DIR = Path(__file__).resolve().parent
if str(_ML_DIR) not in sys.path:
    sys.path.insert(0, str(_ML_DIR))

from qalb_ml.config import FS  # noqa: E402
from qalb_ml.preprocess import clean_signal, resample  # noqa: E402
from qalb_ml.quality import flatline_fraction, signal_quality  # noqa: E402

REPO_ROOT = _ML_DIR.parent
DATA_RAW_DIR = REPO_ROOT / "data" / "raw"
DEFAULT_OUTPUT = REPO_ROOT / "firmware" / "include" / "ecg_sample.h"

SUPPORTED_DATASETS = ("mitdb", "chfdb")
DEFAULT_RECORDS = {
    "mitdb": "233",
    "chfdb": "chf01",
}

PAD_SECONDS = 2.0
MIN_SAMPLES = 90  # Matches firmware BATCH_SIZE
MAX_ABS_MV = 20.0
SAMPLES_PER_LINE = 10


def list_dataset_records(dataset: str, raw_dir: Path = DATA_RAW_DIR) -> list[str]:
    """Return sorted WFDB record names available in ``raw_dir / dataset``."""
    if dataset not in SUPPORTED_DATASETS:
        raise ValueError(
            f"Unsupported dataset {dataset!r}. Choose from: {', '.join(SUPPORTED_DATASETS)}."
        )
    ds_dir = Path(raw_dir) / dataset
    if not ds_dir.is_dir():
        return []
    return sorted(p.stem for p in ds_dir.glob("*.hea"))


def _unit_scale_to_mv(unit: str | None) -> float:
    """Return multiplier converting ``unit`` to millivolts (mV)."""
    normalized = (unit or "mV").strip()
    scales = {
        "": 1.0,
        "mV": 1.0,
        "mv": 1.0,
        "uV": 1e-3,
        "uv": 1e-3,
        "V": 1e3,
        "v": 1e3,
    }
    if normalized not in scales:
        raise ValueError(f"Unsupported signal unit {unit!r}; expected mV, uV, or V.")
    return scales[normalized]


def load_and_preprocess_segment(
    dataset: str,
    record: str,
    *,
    lead: str | None = None,
    start_s: float = 0.0,
    duration_s: float = 10.0,
    clean: bool = False,
    raw_dir: Path = DATA_RAW_DIR,
) -> tuple[np.ndarray, dict]:
    """Read a padded slice of a WFDB record, resample to 360 Hz, and validate.

    Uses ``wfdb.rdheader`` plus bounded ``sampfrom``/``sampto`` reads so multi-hour
    ``chfdb`` recordings (~54 MB each) load quickly without reading the full file.
    """
    if dataset not in SUPPORTED_DATASETS:
        raise ValueError(
            f"Unsupported dataset {dataset!r}. Choose from: {', '.join(SUPPORTED_DATASETS)}."
        )
    if start_s < 0:
        raise ValueError(f"--start must be >= 0, got {start_s}.")
    if duration_s <= 0:
        raise ValueError(f"--duration must be > 0, got {duration_s}.")

    record_path = Path(raw_dir) / dataset / record
    hea_path = record_path.with_suffix(".hea")
    if not hea_path.is_file():
        available = list_dataset_records(dataset, raw_dir=raw_dir)
        hint = f" Available: {', '.join(available[:10])}{'...' if len(available) > 10 else ''}" if available else ""
        raise FileNotFoundError(f"Record not found: {hea_path}.{hint}")

    header = wfdb.rdheader(str(record_path))
    fs_in = float(header.fs)
    if fs_in <= 0:
        raise ValueError(f"Invalid sampling rate {fs_in} in {hea_path}.")

    total_duration_s = header.sig_len / fs_in
    if start_s + duration_s > total_duration_s + 1e-9:
        raise ValueError(
            f"Requested window [{start_s:g}s, {start_s + duration_s:g}s] exceeds "
            f"record {dataset}/{record} duration ({total_duration_s:.2f}s)."
        )

    sig_names = list(header.sig_name)
    if not sig_names:
        raise ValueError(f"Record {dataset}/{record} declares no signal channels.")

    if lead is not None:
        if lead not in sig_names:
            raise ValueError(
                f"Lead {lead!r} not found in {dataset}/{record}. "
                f"Available leads: {', '.join(sig_names)}."
            )
        ch = sig_names.index(lead)
    else:
        ch = sig_names.index("MLII") if "MLII" in sig_names else 0
    selected_lead = sig_names[ch]

    start_samp = int(round(start_s * fs_in))
    end_samp = int(round((start_s + duration_s) * fs_in))
    pad_samp = int(round(PAD_SECONDS * fs_in))
    read_from = max(0, start_samp - pad_samp)
    read_to = min(int(header.sig_len), end_samp + pad_samp)

    rec = wfdb.rdrecord(str(record_path), sampfrom=read_from, sampto=read_to, channels=[ch])
    if rec.p_signal is None or rec.p_signal.size == 0:
        raise ValueError(f"Record {dataset}/{record} returned empty signal data.")

    unit = rec.units[0] if rec.units else "mV"
    scale = _unit_scale_to_mv(unit)
    signal = rec.p_signal[:, 0].astype(np.float64) * scale

    finite = np.isfinite(signal)
    if finite.mean() < 0.99:
        raise ValueError(
            f"Too many non-finite samples in {dataset}/{record} ({(1.0 - finite.mean()) * 100:.1f}%)."
        )
    if not finite.all():
        finite_idx = np.flatnonzero(finite)
        signal = np.interp(np.arange(len(signal)), finite_idx, signal[finite_idx])

    resampled = resample(signal, fs_in, FS)
    if clean:
        resampled = clean_signal(resampled, fs=FS)

    trim_start = int(round((start_samp - read_from) * FS / fs_in))
    target_len = int(round(duration_s * FS))
    segment = resampled[trim_start : trim_start + target_len]

    if len(segment) != target_len:
        raise ValueError(
            f"Resampled segment length mismatch: expected {target_len}, got {len(segment)}."
        )
    if target_len < MIN_SAMPLES:
        raise ValueError(
            f"Generated segment has {target_len} samples; minimum is {MIN_SAMPLES} (one firmware batch)."
        )
    if not np.all(np.isfinite(segment)):
        raise ValueError("Preprocessed segment contains non-finite values.")
    if np.ptp(segment) <= 1e-4:
        raise ValueError("Preprocessed segment is flat (peak-to-peak <= 0.0001 mV).")
    if flatline_fraction(segment) > 0.8:
        raise ValueError("Preprocessed segment is mostly flatline (>80%).")

    max_abs = float(np.max(np.abs(segment)))
    if max_abs > MAX_ABS_MV:
        raise ValueError(
            f"Preprocessed segment amplitude {max_abs:.2f} mV exceeds sanity limit (+/-{MAX_ABS_MV:g} mV)."
        )

    quality = signal_quality(segment, FS)
    meta = {
        "dataset": dataset,
        "record": record,
        "lead": selected_lead,
        "original_fs": fs_in,
        "fs": FS,
        "units": "mV",
        "start_s": float(start_s),
        "duration_s": float(duration_s),
        "cleaned": bool(clean),
        "sample_count": int(target_len),
        "min_mv": float(np.min(segment)),
        "max_mv": float(np.max(segment)),
        "std_mv": float(np.std(segment)),
        "quality_score": float(quality["score"]),
    }
    return segment, meta


def format_ecg_header(samples: np.ndarray, meta: dict) -> str:
    """Format 360 Hz mV samples into the C++ header expected by ``firmware/src/main.cpp``."""
    arr = np.asarray(samples, dtype=np.float64)
    count = int(arr.size)
    if count != int(meta["sample_count"]):
        raise ValueError(f"Sample count mismatch: array has {count}, meta has {meta['sample_count']}.")

    end_s = meta["start_s"] + meta["duration_s"]
    mode = "cleaned" if meta["cleaned"] else "raw"
    orig_fs = meta["original_fs"]
    orig_fs_str = f"{int(orig_fs)}" if float(orig_fs).is_integer() else f"{orig_fs:g}"

    lines = [
        "#pragma once",
        "",
        "#include <pgmspace.h>",
        "#include <stddef.h>",
        "",
        "// Generated by ml/generate_ecg_header.py",
        f"// Source: data/raw/{meta['dataset']}/{meta['record']} "
        f"(lead {meta['lead']}, {orig_fs_str} Hz -> {meta['fs']} Hz, {meta['units']})",
        f"// Window: {meta['start_s']:g}s-{end_s:g}s "
        f"({meta['duration_s']:g}s, {count} samples, {mode})",
        f"static const size_t ECG_SAMPLE_COUNT = {count};",
        "static const float ECG_SAMPLES[ECG_SAMPLE_COUNT] PROGMEM = {",
    ]

    for i in range(0, count, SAMPLES_PER_LINE):
        chunk = arr[i : i + SAMPLES_PER_LINE]
        formatted = []
        for idx, val in enumerate(chunk):
            cleaned_val = 0.0 if abs(float(val)) < 5e-5 else float(val)
            is_last = (i + idx) == (count - 1)
            formatted.append(f"{cleaned_val:.4f}f" + ("" if is_last else ","))
        lines.append("    " + " ".join(formatted))

    lines.append("};")
    lines.append("")
    return "\n".join(lines)


def generate_ecg_header(
    dataset: str,
    record: str,
    *,
    lead: str | None = None,
    start_s: float = 0.0,
    duration_s: float = 10.0,
    clean: bool = False,
    output: Path = DEFAULT_OUTPUT,
    raw_dir: Path = DATA_RAW_DIR,
) -> tuple[Path, dict]:
    """Load, preprocess, validate, and write ``ecg_sample.h``."""
    samples, meta = load_and_preprocess_segment(
        dataset,
        record,
        lead=lead,
        start_s=start_s,
        duration_s=duration_s,
        clean=clean,
        raw_dir=raw_dir,
    )
    content = format_ecg_header(samples, meta)
    out_path = Path(output)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(content, encoding="utf-8")
    return out_path, meta


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Generate firmware/include/ecg_sample.h from data/raw/mitdb or data/raw/chfdb.",
    )
    parser.add_argument(
        "--dataset",
        choices=SUPPORTED_DATASETS,
        default="mitdb",
        help="Source PhysioNet dataset under data/raw/ (default: mitdb).",
    )
    parser.add_argument(
        "--record",
        default=None,
        help="Record name within the dataset (defaults: mitdb=233, chfdb=chf01).",
    )
    parser.add_argument(
        "--lead",
        default=None,
        help="Signal channel/lead name (default: MLII if present, else first channel).",
    )
    parser.add_argument(
        "--start",
        type=float,
        default=0.0,
        help="Window start time in seconds (default: 0.0).",
    )
    parser.add_argument(
        "--duration",
        type=float,
        default=10.0,
        help="Window duration in seconds (default: 10.0).",
    )
    parser.add_argument(
        "--clean",
        action="store_true",
        help="Apply baseline removal and 0.5-40 Hz band-pass before writing samples.",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT,
        help=f"Output header path (default: {DEFAULT_OUTPUT}).",
    )
    parser.add_argument(
        "--list",
        action="store_true",
        help="List available records in mitdb and chfdb and exit.",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = _build_parser()
    args = parser.parse_args(argv)

    if args.list:
        for ds in SUPPORTED_DATASETS:
            records = list_dataset_records(ds)
            print(f"{ds} ({len(records)}): {', '.join(records) if records else '(none)'}")
        return 0

    record = args.record or DEFAULT_RECORDS[args.dataset]
    out_path, meta = generate_ecg_header(
        args.dataset,
        record,
        lead=args.lead,
        start_s=args.start,
        duration_s=args.duration,
        clean=args.clean,
        output=args.output,
    )
    orig_fs = meta["original_fs"]
    orig_fs_str = f"{int(orig_fs)}" if float(orig_fs).is_integer() else f"{orig_fs:g}"
    mode = "cleaned" if meta["cleaned"] else "raw"
    print(
        f"Wrote {out_path} | {meta['dataset']}/{meta['record']} lead={meta['lead']} "
        f"{orig_fs_str}Hz->{meta['fs']}Hz ({mode}) n={meta['sample_count']} "
        f"range=[{meta['min_mv']:.4f}, {meta['max_mv']:.4f}] mV "
        f"quality={meta['quality_score']:.2f}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
