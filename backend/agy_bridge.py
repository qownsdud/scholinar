import asyncio
import json
import os
import re
import shutil
import time
from pathlib import Path
from typing import Any, AsyncGenerator, Dict, List, Optional, Tuple

import httpx

SANDBOX_CWD = Path("/tmp/scholinar_agy_sandbox")
SANDBOX_CWD.mkdir(parents=True, exist_ok=True)

# Linux MAX_ARG_STRLEN is 131,072 bytes per argv element. Keep safe margin.
MAX_PROMPT_BYTES = 105_000

DEFAULT_MODELS: List[Dict[str, str]] = [
    {"id": "gemini-4-neon-low", "label": "Gemini Neon (빠른 독해)"},
    {"id": "gemini-4-neon-medium", "label": "Gemini Neon (표준 추론)"},
    {"id": "gemini-4-carbon-medium", "label": "Gemini Carbon (심층 추론)"},
    {"id": "gemini-4-carbon-high", "label": "Gemini Carbon High (정밀)"},
    {"id": "gemini-helium-low", "label": "Gemini Helium (초고속)"},
]


def find_agy_binary() -> Optional[str]:
    env_bin = os.environ.get("AGY_BIN")
    if env_bin and Path(env_bin).is_file():
        return env_bin
    which_bin = shutil.which("agy")
    if which_bin:
        return which_bin
    home_bin = Path.home() / ".gemini" / "bin" / "agy"
    if home_bin.is_file():
        return str(home_bin)
    return None


def get_engine_status() -> Dict[str, Any]:
    agy_bin = find_agy_binary()
    has_api_key = bool(os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY"))
    return {
        "agy_available": bool(agy_bin),
        "agy_path": agy_bin or "",
        "gemini_api_key_fallback": has_api_key,
        "default_model": DEFAULT_MODELS[0]["id"],
        "models": DEFAULT_MODELS,
    }


def _truncate_prompt_utf8(prompt: str, max_bytes: int = MAX_PROMPT_BYTES) -> str:
    encoded = prompt.encode("utf-8")
    if len(encoded) <= max_bytes:
        return prompt
    trimmed = encoded[:max_bytes].decode("utf-8", errors="ignore")
    return trimmed + "\n\n[...지면 관계상 이후 원문 생략...]"


def split_body_and_followups(full_text: str) -> Tuple[str, List[str]]:
    """
    Splits streamed LLM output around '---FOLLOWUPS---' into:
    (clean_markdown_body, [followup_q1, followup_q2, followup_q3])
    """
    if "---FOLLOWUPS---" not in full_text:
        return full_text.strip(), []

    parts = full_text.split("---FOLLOWUPS---", 1)
    body = parts[0].strip()
    raw_fups = parts[1].strip()
    followups: List[str] = []
    for line in raw_fups.splitlines():
        line = line.strip()
        if not line:
            continue
        cleaned = re.sub(r"^(?:[-*•]|\d+[.)])\s*", "", line).strip()
        if cleaned:
            followups.append(cleaned)
    return body, followups[:4]


async def stream_antigravity_gemini(
    prompt: str,
    *,
    model: Optional[str] = None,
    effort: str = "low",
) -> AsyncGenerator[Dict[str, Any], None]:
    """
    Streams response tokens from Antigravity Gemini (`agy` CLI) via NDJSON stream-json.
    Falls back to GEMINI_API_KEY REST API only if `agy` binary is unavailable.
    """
    safe_prompt = _truncate_prompt_utf8(prompt)
    agy_bin = find_agy_binary()
    started_at = time.time()

    if not agy_bin:
        api_key = os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY")
        if not api_key:
            yield {
                "type": "error",
                "message": "Antigravity CLI(agy) 또는 GEMINI_API_KEY를 찾을 수 없습니다. agy 로그인 상태를 확인해 주세요.",
            }
            return
        async for ev in _stream_gemini_rest_fallback(safe_prompt, api_key):
            yield ev
        return

    chosen_model = model or DEFAULT_MODELS[0]["id"]
    # Note: Antigravity model IDs (e.g. gemini-4-neon-low / -medium / -high) already encode
    # the reasoning effort tier; passing --effort alongside --model causes a flag conflict.
    cmd = [
        agy_bin,
        "--output-format",
        "stream-json",
        "--disable-slash-commands",
        "--model",
        chosen_model,
        f"--print={safe_prompt}",
    ]

    yield {"type": "reasoning_start", "model": chosen_model}

    proc = await asyncio.create_subprocess_exec(
        *cmd,
        cwd=str(SANDBOX_CWD),
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )

    accumulated = ""
    followups_marker_seen = False
    emitted_body_len = 0
    thinking_tokens = 0
    agy_conv_id = ""

    try:
        assert proc.stdout is not None
        while True:
            raw_line = await proc.stdout.readline()
            if not raw_line:
                break
            line = raw_line.decode("utf-8", errors="replace").strip()
            if not line or not line.startswith("{"):
                continue
            try:
                evt = json.loads(line)
            except json.JSONDecodeError:
                continue

            ev_name = evt.get("event")
            if ev_name == "init":
                agy_conv_id = evt.get("conversation_id", "")
            elif ev_name == "step_update":
                su = evt.get("step_update") or {}
                if su.get("step_type") == "agent_response":
                    thought_delta = su.get("thinking_delta") or su.get("thought_delta") or ""
                    if thought_delta:
                        yield {"type": "thinking_delta", "text": thought_delta}

                    delta = su.get("text_delta") or ""
                    if delta:
                        if emitted_body_len == 0:
                            yield {
                                "type": "reasoning_done",
                                "elapsed": round(time.time() - started_at, 1),
                            }
                        accumulated += delta

                        # Stream body tokens smoothly while holding back "---FOLLOWUPS---" tail
                        if not followups_marker_seen:
                            marker_idx = accumulated.find("---FOLLOWUPS---")
                            if marker_idx != -1:
                                followups_marker_seen = True
                                new_chunk = accumulated[emitted_body_len:marker_idx]
                                if new_chunk:
                                    emitted_body_len += len(new_chunk)
                                    yield {"type": "delta", "text": new_chunk}
                            else:
                                # Keep a small 16-char lookahead buffer in case "---FOLLOWUPS---" is partially arriving
                                safe_end = max(emitted_body_len, len(accumulated) - 16)
                                if safe_end > emitted_body_len:
                                    new_chunk = accumulated[emitted_body_len:safe_end]
                                    emitted_body_len = safe_end
                                    yield {"type": "delta", "text": new_chunk}

                    usage = su.get("usage") or {}
                    if usage.get("thinking_tokens"):
                        thinking_tokens = usage["thinking_tokens"]

            elif ev_name == "result":
                res = evt.get("result") or {}
                if res.get("status") == "ERROR":
                    err_msg = res.get("error") or "Antigravity 모델 응답 오류가 발생했습니다."
                    yield {"type": "error", "message": err_msg}
                    return
                if not accumulated and res.get("response"):
                    accumulated = res["response"]

        await proc.wait()

        # Flush any remaining body text prior to ---FOLLOWUPS---
        if not followups_marker_seen:
            marker_idx = accumulated.find("---FOLLOWUPS---")
            end_pos = marker_idx if marker_idx != -1 else len(accumulated)
            if end_pos > emitted_body_len:
                yield {"type": "delta", "text": accumulated[emitted_body_len:end_pos]}

        body, followups = split_body_and_followups(accumulated)
        elapsed = round(time.time() - started_at, 1)
        yield {
            "type": "done",
            "body": body,
            "followups": followups,
            "elapsed": elapsed,
            "thinking_tokens": thinking_tokens,
            "agy_conversation_id": agy_conv_id,
        }
    except asyncio.CancelledError:
        proc.kill()
        raise
    finally:
        if proc.returncode is None:
            try:
                proc.kill()
            except ProcessLookupError:
                pass


async def collect_antigravity_gemini(
    prompt: str,
    *,
    model: Optional[str] = None,
    effort: str = "low",
) -> str:
    """Non-streaming helper (e.g., for Mindmap JSON generation)."""
    final_body = ""
    chunks: List[str] = []
    async for ev in stream_antigravity_gemini(prompt, model=model, effort=effort):
        if ev["type"] == "delta":
            chunks.append(ev["text"])
        elif ev["type"] == "done":
            final_body = ev.get("body") or "".join(chunks)
    return final_body or "".join(chunks)


async def _stream_gemini_rest_fallback(
    prompt: str,
    api_key: str,
) -> AsyncGenerator[Dict[str, Any], None]:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse&key={api_key}"
    started = time.time()
    yield {"type": "reasoning_start", "model": "gemini-2.5-flash"}
    accumulated = ""
    first = True
    async with httpx.AsyncClient(timeout=90.0) as client:
        async with client.stream(
            "POST",
            url,
            json={"contents": [{"parts": [{"text": prompt}]}]},
        ) as resp:
            resp.raise_for_status()
            async for line in resp.aiter_lines():
                if not line.startswith("data: "):
                    continue
                payload = line[6:].strip()
                if not payload or payload == "[DONE]":
                    continue
                try:
                    obj = json.loads(payload)
                    parts = obj["candidates"][0]["content"]["parts"]
                    txt = "".join(p.get("text", "") for p in parts)
                    if txt:
                        if first:
                            first = False
                            yield {"type": "reasoning_done", "elapsed": round(time.time() - started, 1)}
                        accumulated += txt
                        if "---FOLLOWUPS---" not in accumulated:
                            yield {"type": "delta", "text": txt}
                except Exception:
                    continue

    body, followups = split_body_and_followups(accumulated)
    yield {
        "type": "done",
        "body": body,
        "followups": followups,
        "elapsed": round(time.time() - started, 1),
        "thinking_tokens": 0,
        "agy_conversation_id": "",
    }
