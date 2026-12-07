"""Refresh each research report once per published batch with independent retries."""
import json
import os
import subprocess
from datetime import datetime

os.environ.setdefault("OPENBLAS_NUM_THREADS","1")
from workstation_data import PRIVATE, ROOT, active_site
from workstation_forecasts import CHRONOS_VERSION, LGB_VERSION, SEQUENCE_VERSION, direction_path, fit_path
from workstation_forward import CHINA, SHADOW_STUDIES, TRACKED_STUDIES, freeze_direction, update_forward
from workstation_direction_study import run as direction_study
from workstation_crossmarket_study import run as crossmarket_study, generalization_receipt, source_receipt, verify_calls


def valid_report(folder, pattern, batch, version):
    for file in sorted(folder.glob(pattern), reverse=True):
        try:
            report = json.loads(file.read_bytes())
        except (OSError, ValueError):
            continue
        return report.get("market_generated_at") == batch and report.get("method_version") == version
    return False


def main():
    status = json.loads((active_site() / "data/status.json").read_bytes())
    if not status.get("closingCheck") or not status["coverage"]["usable"]:
        raise ValueError("No independently checked market batch")
    folder = PRIVATE / "model-audits"
    cpu = ROOT / "runtime/ml/Scripts/python.exe"
    gpu = ROOT / "runtime/ml-cuda/Scripts/python.exe"
    errors = []
    from workstation_calendar_live import run as fast_close, verify_sealed
    from workstation_entry_study import run as entry_study
    try:
        _,entry_state=entry_study()
        print("next-open watch",entry_state,flush=True)
    except (OSError,ValueError,RuntimeError) as exc:
        print("next-open watch failed",exc,flush=True)
        errors.append("next-open watch")
    try:
        print("Close forecasts",fast_close(),flush=True)
    except (OSError,ValueError,RuntimeError) as exc:
        print("Fast paired close forecasts failed:",exc,flush=True)
        errors.append("paired close forecasts")
    from workstation_calendar_live import seal_window
    calendar=json.loads((active_site()/"data/calendar.json").read_bytes())["sessions"]
    if seal_window(calendar,status["dataThrough"],datetime.now(CHINA)):
        for version,runtime in zip(SHADOW_STUDIES,(cpu,gpu,cpu),strict=True):
            try:
                subprocess.run([runtime,ROOT/"workstation_shadow_live.py",version],check=True,timeout=1200,
                               env=dict(os.environ,PYTHONIOENCODING="utf-8",OPENBLAS_NUM_THREADS="1"))
            except (OSError,subprocess.SubprocessError) as exc:
                print("Research close forecast failed:",version,exc,flush=True)
                errors.append(version)
    for model, pattern in (("chronos", "chronos-*Z.json"), ("lightgbm", "lightgbm-*Z.summary.json")):
        version = CHRONOS_VERSION if model == "chronos" else LGB_VERSION
        if valid_report(folder, pattern, status["generatedAt"], version) and (model!="lightgbm" or fit_path(status["generatedAt"]).is_file()):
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
    data = active_site() / "data"
    update_forward(data)
    current = json.loads((data/"status.json").read_bytes())
    study = direction_study(data)
    sessions=json.loads((data/"calendar.json").read_bytes())["sessions"]
    freeze_direction(study,current,sessions,datetime.now(CHINA))
    for version in TRACKED_STUDIES:
        try:
            if version==SEQUENCE_VERSION and gpu.is_file() and not direction_path(current["generatedAt"],version).is_file():
                subprocess.run([gpu,ROOT/"workstation_crossmarket_study.py","--sequence"],
                               check=True,timeout=3600,env=dict(os.environ,PYTHONIOENCODING="utf-8"))
            report=crossmarket_study(data,version)
            verify_sealed(report)
            if not (folder/f"forward-{version}-{current['dataThrough']}.json").is_file():
                verify_calls(report)
                freeze_direction(report,current,sessions,datetime.now(CHINA))
            source_receipt(report,data)
            generalization_receipt(report)
        except (OSError,ValueError,RuntimeError,subprocess.SubprocessError) as exc:
            print(version,"failed:",exc,flush=True)
            errors.append(version)
    if errors:
        raise RuntimeError("Model validation failed: " + ", ".join(errors))


if __name__ == "__main__":
    main()
