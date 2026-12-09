import httpx
import pytest

from triage.actions import Guardrails, Remediator
from triage.store import Store


class FakeDocker:
    def __init__(self) -> None:
        self.restarted: list[str] = []

    async def restart(self, service: str) -> None:
        self.restarted.append(service)


@pytest.fixture
def setup():
    store = Store(":memory:")
    guard = Guardrails(store, ["frontend-api", "orders", "payments"], max_actions=2,
                       window_seconds=600, cooldown_seconds=0)
    deploys: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        deploys.append({"url": str(request.url), "body": request.content.decode()})
        return httpx.Response(200, json={"ok": True})

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    docker = FakeDocker()
    rem = Remediator(guard, docker, http, lambda s: f"http://{s}:8000")
    return store, rem, docker, deploys


async def test_restart_runs_and_is_audited(setup):
    store, rem, docker, _ = setup
    out = await rem.execute(1, {"type": "restart", "target": "payments", "params": {}}, "alice")
    assert out.ok and docker.restarted == ["payments"]
    rows, _ = store.list_audit()
    assert rows[0]["outcome"] == "executed" and rows[0]["actor"] == "alice"


async def test_rollback_calls_deploy_hook(setup):
    _, rem, _, deploys = setup
    out = await rem.execute(1, {"type": "rollback", "target": "orders", "params": {"to_version": "v1"}}, "bob")
    assert out.ok
    assert deploys[0]["url"] == "http://orders:8000/admin/deploy"
    assert '"v1"' in deploys[0]["body"]


@pytest.mark.parametrize(
    "action, reason",
    [
        ({"type": "restart", "target": "postgres", "params": {}}, "allowlist"),
        ({"type": "restart", "target": "agent", "params": {}}, "allowlist"),
        ({"type": "escalate", "target": "postgres", "params": {}}, "not executable"),
        ({"type": "delete_volume", "target": "orders", "params": {}}, "not executable"),
        ({"type": "rollback", "target": "orders", "params": {}}, "previous version"),
    ],
)
async def test_blocked_actions_never_run(setup, action, reason):
    store, rem, docker, deploys = setup
    out = await rem.execute(1, action, "alice")
    assert not out.ok and out.outcome == "blocked" and reason in out.detail
    assert docker.restarted == [] and deploys == []
    assert store.list_audit()[0][0]["outcome"] == "blocked"


async def test_rate_limit_stops_restart_loops(setup):
    _, rem, docker, _ = setup
    action = {"type": "restart", "target": "payments", "params": {}}
    assert (await rem.execute(1, action, "auto")).ok
    assert (await rem.execute(2, action, "auto")).ok
    third = await rem.execute(3, action, "auto")
    assert third.outcome == "blocked" and "restart loop" in third.detail
    assert docker.restarted == ["payments", "payments"]
