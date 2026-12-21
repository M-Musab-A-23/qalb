"""Tests for ml/generate_ecg_header.py."""
from __future__ import annotations

import re
import sys
from pathlib import Path

import numpy as np
import pytest

ML_DIR = Path(__file__).resolve().parent.parent
if str(ML_DIR) not in sys.path:
    sys.path.insert(0, str(ML_DIR))

from generate_ecg_header import (  # noqa: E402
    DATA_RAW_DIR,
    format_ecg_header,
    generate_ecg_header,
    list_dataset_records,
    load_and_preprocess_segment,
    main,
)

HAS_CHF01 = (DATA_RAW_DIR / "chfdb" / "chf01.hea").is_file()
HAS_MIT233 = (DATA_RAW_DIR / "mitdb" / "233.hea").is_file()


def _parse_header_samples(text: str) -> tuple[int, np.ndarray]:
    count_match = re.search(r"static const size_t ECG_SAMPLE_COUNT = (\d+);", text)
    assert count_match is not None, "Missing ECG_SAMPLE_COUNT declaration"
    count = int(count_match.group(1))

    arr_match = re.search(
        r"static const float ECG_SAMPLES\[ECG_SAMPLE_COUNT\] PROGMEM = \{(.*?)\};",
        text,
        re.DOTALL,
    )
    assert arr_match is not None, "Missing PROGMEM ECG_SAMPLES array"

    body = arr_match.group(1).strip()
    assert not body.endswith(","), "Array must not have a trailing comma"
    tokens = [tok.strip() for tok in body.split(",") if tok.strip()]
    assert len(tokens) == count
    assert all(tok.endswith("f") for tok in tokens)
    values = np.asarray([float(tok[:-1]) for tok in tokens], dtype=np.float64)
    return count, values


@pytest.mark.skipif(not HAS_CHF01, reason="data/raw/chfdb/chf01 not present")
def test_chfdb_resample_and_header_format(tmp_path: Path):
    out_file = tmp_path / "ecg_sample.h"
    written, meta = generate_ecg_header(
        "chfdb", "chf01", start_s=60.0, duration_s=10.0, output=out_file
    )
    assert written == out_file
    assert meta["original_fs"] == 250.0
    assert meta["fs"] == 360
    assert meta["units"] == "mV"
    assert meta["lead"] == "ECG1"
    assert meta["sample_count"] == 3600

    text = out_file.read_text(encoding="utf-8")
    assert "#pragma once" in text
    assert "#include <pgmspace.h>" in text
    assert "data/raw/chfdb/chf01" in text
    assert "250 Hz -> 360 Hz" in text

    count, samples = _parse_header_samples(text)
    assert count == 3600
    assert np.all(np.isfinite(samples))
    assert np.ptp(samples) > 0.2
    assert np.max(np.abs(samples)) < 20.0


@pytest.mark.skipif(not HAS_MIT233, reason="data/raw/mitdb/233 not present")
def test_mitdb_default_mlii_and_clean_option():
    raw_seg, raw_meta = load_and_preprocess_segment(
        "mitdb", "233", start_s=0.0, duration_s=10.0, clean=False
    )
    clean_seg, clean_meta = load_and_preprocess_segment(
        "mitdb", "233", start_s=0.0, duration_s=10.0, clean=True
    )

    assert raw_meta["lead"] == "MLII"
    assert raw_meta["original_fs"] == 360.0
    assert raw_meta["fs"] == 360
    assert raw_meta["cleaned"] is False
    assert clean_meta["cleaned"] is True
    assert len(raw_seg) == 3600
    assert len(clean_seg) == 3600
    assert np.all(np.isfinite(clean_seg))
    assert not np.allclose(raw_seg, clean_seg)

    header = format_ecg_header(clean_seg, clean_meta)
    assert "cleaned)" in header
    count, values = _parse_header_samples(header)
    assert count == 3600
    assert np.all(np.isfinite(values))


@pytest.mark.skipif(not HAS_MIT233, reason="data/raw/mitdb/233 not present")
def test_error_handling():
    with pytest.raises(FileNotFoundError):
        load_and_preprocess_segment("mitdb", "999999", start_s=0.0, duration_s=10.0)

    with pytest.raises(ValueError, match="Lead"):
        load_and_preprocess_segment("mitdb", "233", lead="NONEXISTENT", start_s=0.0, duration_s=10.0)

    with pytest.raises(ValueError, match="exceeds"):
        load_and_preprocess_segment("mitdb", "233", start_s=10000.0, duration_s=10.0)


@pytest.mark.skipif(not (HAS_CHF01 and HAS_MIT233), reason="Raw datasets not present")
def test_cli_list_and_output(tmp_path: Path, capsys: pytest.CaptureFixture[str]):
    assert main(["--list"]) == 0
    out = capsys.readouterr().out
    assert "mitdb" in out and "233" in out
    assert "chfdb" in out and "chf01" in out

    assert "chf01" in list_dataset_records("chfdb")
    assert "233" in list_dataset_records("mitdb")

    header_path = tmp_path / "cli_ecg.h"
    rc = main([
        "--dataset", "mitdb",
        "--record", "233",
        "--start", "0",
        "--duration", "5",
        "--output", str(header_path),
    ])
    assert rc == 0
    count, values = _parse_header_samples(header_path.read_text(encoding="utf-8"))
    assert count == 1800
    assert np.all(np.isfinite(values))
