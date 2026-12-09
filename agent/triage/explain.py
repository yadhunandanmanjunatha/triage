"""Plain-language incident explanations.

Rules mode (default) builds the explanation from a template. When
LLM_PROVIDER=anthropic and ANTHROPIC_API_KEY is set, Claude rewrites the same
evidence into a short narrative. The LLM never chooses or changes the action:
it only explains the diagnosis the rules already made.
"""

from __future__ import annotations

import json
import logging

log = logging.getLogger("triage.explain")

HYPOTHESIS_TEXT = {
    "crash": "the service stopped responding (its container is not running or not answering)",
    "bad_deploy": "a recent deploy introduced errors",
    "degraded_process": "the service itself became slow or started failing while its dependencies stayed healthy",
    "dependency_degraded": "a shared datastore became slow or started failing",
}

SYSTEM_PROMPT = (
    "You write incident summaries for on-call engineers. You receive a JSON diagnosis of a "
    "microservices incident: the root-cause service, a hypothesis, the evidence, the services "
    "affected upstream, and the action that was already chosen. Write 3 to 5 plain sentences: "
    "what broke, how the failure spread to the other services, and why the chosen action should "
    "fix it. Use only facts present in the JSON. Do not propose a different action. No headings, "
    "no bullet points, no markdown."
)


def rules_explanation(diagnosis: dict, container_state: dict | None = None) -> str:
    root = diagnosis["root"]
    suspects = {s["node"]: s for s in diagnosis["suspects"]}
    top = suspects[root]
    evidence = "; ".join(f["text"] for f in top["findings"][:3]) or top["reason"]
    parts = [
        f"Root cause: {root}. Most likely {HYPOTHESIS_TEXT.get(diagnosis['hypothesis'], diagnosis['hypothesis'])}.",
        f"Evidence: {evidence}.",
    ]
    if container_state and container_state.get("status"):
        parts.append(
            f"Container state: {container_state['status']}"
            + (f", exit code {container_state['exit_code']}" if container_state.get("exit_code") is not None else "")
            + "."
        )
    if diagnosis["impact"]:
        spread = []
        for name in diagnosis["impact"]:
            s = suspects.get(name)
            if s and s["findings"]:
                spread.append(f"{name} ({s['findings'][0]['text']})")
            else:
                spread.append(name)
        parts.append("The failure spread upstream to: " + ", ".join(spread) + ".")
    parts.append(f"Proposed action: {diagnosis['action']['reason']}")
    parts.append(f"Confidence {diagnosis['confidence']:.0%}.")
    return " ".join(parts)


async def llm_explanation(model: str, diagnosis: dict, container_state: dict | None) -> str | None:
    """Return Claude's explanation, or None to fall back to rules."""
    try:
        import anthropic

        client = anthropic.AsyncAnthropic()
        payload = {"diagnosis": diagnosis, "root_container_state": container_state}
        response = await client.with_options(timeout=60.0).beta.messages.create(
            model=model,
            max_tokens=16000,
            betas=["server-side-fallback-2026-07-01"],
            extra_body={"fallbacks": "default"},
            system=SYSTEM_PROMPT,
            messages=[{"role": "user", "content": json.dumps(payload, default=str)}],
        )
        if response.stop_reason == "refusal":
            log.warning("explanation refused; using rules text")
            return None
        text = "".join(b.text for b in response.content if b.type == "text").strip()
        return text or None
    except Exception as exc:  # network, auth, rate limit: rules text is always available
        log.warning("LLM explanation failed (%s); using rules text", type(exc).__name__)
        return None
