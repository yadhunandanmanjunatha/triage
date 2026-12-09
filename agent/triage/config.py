"""Settings, all from environment variables (see .env.example)."""

from __future__ import annotations

import os
from dataclasses import dataclass, field


def _list(name: str, default: str) -> list[str]:
    return [x.strip() for x in os.environ.get(name, default).split(",") if x.strip()]


def _bool(name: str, default: bool) -> bool:
    return os.environ.get(name, str(default)).strip().lower() in ("1", "true", "yes", "on")


@dataclass(frozen=True)
class Settings:
    services: list[str] = field(default_factory=lambda: _list("SERVICES", "frontend-api,orders,payments"))
    datastores: list[str] = field(default_factory=lambda: _list("DATASTORES", "postgres,redis"))
    service_port: int = int(os.environ.get("SERVICE_PORT", "8000"))

    tick_seconds: float = float(os.environ.get("TICK_SECONDS", "2"))
    window_ticks: int = int(os.environ.get("WINDOW_TICKS", "3"))
    open_after_ticks: int = int(os.environ.get("OPEN_AFTER_TICKS", "2"))
    resolve_after_ticks: int = int(os.environ.get("RESOLVE_AFTER_TICKS", "5"))
    change_window_seconds: float = float(os.environ.get("CHANGE_WINDOW_SECONDS", "600"))

    auto_remediate: bool = _bool("AUTO_REMEDIATE", False)
    # off | earned | always. AUTO_REMEDIATE=true is the old switch and means "always".
    autonomy: str = os.environ.get("AUTONOMY", "").strip().lower() or (
        "always" if _bool("AUTO_REMEDIATE", False) else "earned")
    trust_threshold: float = float(os.environ.get("TRUST_THRESHOLD", "0.8"))
    trust_z: float = float(os.environ.get("TRUST_Z", "1.2816"))
    trust_min_streak: int = int(os.environ.get("TRUST_MIN_STREAK", "5"))
    trust_window: int = int(os.environ.get("TRUST_WINDOW", "50"))
    verify_seconds: float = float(os.environ.get("VERIFY_SECONDS", "45"))
    drill_interval_seconds: float = float(os.environ.get("DRILL_INTERVAL_SECONDS", "0"))  # 0 = no schedule
    max_actions_per_target: int = int(os.environ.get("MAX_ACTIONS_PER_TARGET", "3"))
    action_window_seconds: float = float(os.environ.get("ACTION_WINDOW_SECONDS", "600"))
    action_cooldown_seconds: float = float(os.environ.get("ACTION_COOLDOWN_SECONDS", "20"))

    docker_url: str = os.environ.get("DOCKER_URL", "http://docker-proxy:2375")
    compose_project: str = os.environ.get("COMPOSE_PROJECT", "triage")
    toxiproxy_url: str = os.environ.get("TOXIPROXY_URL", "http://toxiproxy:8474")

    llm_provider: str = os.environ.get("LLM_PROVIDER", "none").strip().lower()  # none | anthropic
    llm_model: str = os.environ.get("LLM_MODEL", "claude-opus-5-5")

    data_dir: str = os.environ.get("DATA_DIR", "/data")

    def service_url(self, name: str) -> str:
        return f"http://{name}:{self.service_port}"

    @property
    def llm_enabled(self) -> bool:
        return self.llm_provider == "anthropic" and bool(os.environ.get("ANTHROPIC_API_KEY"))


settings = Settings()
