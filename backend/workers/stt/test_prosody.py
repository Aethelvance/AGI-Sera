"""Pure-CPU unit tests for STT vocal prosody extraction."""

from __future__ import annotations

from collections import deque
import unittest

import numpy as np

from server import SAMPLE_RATE, _extract_vocal_prosody


class VocalProsodyTests(unittest.TestCase):
    def test_distinguishes_energetic_fast_vs_quiet_monotone_speech(self) -> None:
        t = np.linspace(0.0, 2.0, SAMPLE_RATE * 2, dtype=np.float32)
        baseline_hist: deque[float] = deque([-24.0, -24.5, -23.8], maxlen=12)

        # Loud, pitch-modulated energetic utterance
        freq_mod = 160.0 + 45.0 * np.sin(2.0 * np.pi * 2.5 * t)
        phase = 2.0 * np.pi * np.cumsum(freq_mod) / SAMPLE_RATE
        loud_sig = (0.18 * np.sin(phase)).astype(np.float32)
        hi = _extract_vocal_prosody(
            loud_sig,
            "oye sera ponme algo increible para bailar ahora mismo ya",
            speech_ms=2000,
            rms_history=baseline_hist,
        )
        self.assertEqual(hi["energy"], "alta")
        self.assertEqual(hi["pace"], "rapido")
        self.assertGreaterEqual(hi["confidence"], 0.70)

        # Quiet, flat monotone utterance
        quiet_hist: deque[float] = deque([-18.0, -18.5, -17.8], maxlen=12)
        quiet_sig = (0.025 * np.sin(2.0 * np.pi * 130.0 * t)).astype(np.float32)
        lo = _extract_vocal_prosody(
            quiet_sig,
            "hola sera estoy cansado hoy",
            speech_ms=3600,
            rms_history=quiet_hist,
        )
        self.assertEqual(lo["energy"], "baja")
        self.assertEqual(lo["pace"], "pausado")
        self.assertEqual(lo["tone"], "plano")
        self.assertGreaterEqual(lo["confidence"], 0.70)


if __name__ == "__main__":
    unittest.main()
