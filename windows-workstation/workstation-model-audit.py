"""Refresh each research report once per published batch with independent retries."""
import json
import os
import subprocess

from workstation_data import PRIVATE, ROOT, active_site


def valid_report(folder, pattern, batch):
    for file in sorted(folder.glob(pattern), reverse=True):
        try:
            report = json.loads(file.read_bytes())
        except (OSError, ValueError):
            continue
        return report.get("market_generated_at") == batch
    return False


def main():
    status = json.loads((active_site() / "data/status.json").read_bytes())
    if not status.get("closingCheck") or not status["coverage"]["usable"]:
        raise ValueError("No independently checked market batch")
    folder = PRIVATE / "model-audits"
    cpu = ROOT / "runtime/ml/Scripts/python.exe"
    gpu = ROOT / "runtime/ml-cuda/Scripts/python.exe"
    errors = []
    for model, pattern in (("chronos", "chronos-*Z.json"), ("lightgbm", "lightgbm-*Z.summary.json")):
        if valid_report(folder, pattern, status["generatedAt"]):
            print(model, "current")
            continue
        script = ROOT / (model + "-audit.py")
        for runtime in ([gpu, cpu] if model == "chronos" and gpu.is_file() else [cpu]):
            env = dict(os.environ, CHRONOS_DEVICE="cuda" if runtime == gpu else "cpu",
                       HF_HUB_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1", PYTHONIOENCODING="utf-8")
            try:
                subprocess.run([runtime, script], env=env, check=True, timeout=1200)
                break
            except (OSError, subprocess.SubprocessError):
                continue
        else:
            errors.append(model)
    if errors:
        raise RuntimeError("Model validation failed: " + ", ".join(errors))


if __name__ == "__main__":
    main()
