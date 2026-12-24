import asyncio
import json
import mimetypes
import re
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncGenerator, Dict, List, Optional, Tuple

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .agy_bridge import (
    collect_antigravity_gemini,
    get_engine_status,
    stream_antigravity_gemini,
)
from .database import (
    BASE_DIR,
    DATA_DIR,
    add_annotation,
    add_artifact,
    add_message,
    create_thread,
    delete_annotation,
    delete_artifact,
    delete_thread,
    get_paper,
    get_thread,
    init_db,
    list_annotations,
    list_papers,
    list_threads,
    update_annotation,
    update_thread,
)
from .pdf_engine import import_paper_from_url_or_arxiv, ingest_pdf_file
from .prompts import (
    build_chat_qa_prompt,
    build_inline_selection_prompt,
    build_mindmap_prompt,
    build_paragraph_reading_prompt,
    build_quick_summary_prompt,
    build_term_explanation_prompt,
)

# Ensure ES module (.mjs) and WebAssembly (.wasm) MIME types are strictly valid for PDF.js v4
mimetypes.add_type("application/javascript", ".mjs")
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("application/wasm", ".wasm")


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    # Seed sample POIL paper into library if empty so user can test immediately or upload their own
    sample_pdf = DATA_DIR / "sample" / "poil_test.pdf"
    if not list_papers() and sample_pdf.is_file():
        try:
            ingest_pdf_file(
                sample_pdf.read_bytes(),
                "POIL: Point-based One-Shot Imitation Learning with Stable Dynamical Systems (2026).pdf",
            )
        except Exception as exc:
            print(f"[Scholinar] Sample PDF seed skipped: {exc}")
    yield


app = FastAPI(title="Scholinar — Academic Paper Reading Assistant", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------- Pydantic Schemas ----------


class ImportPaperRequest(BaseModel):
    identifier: str
    thread_id: Optional[str] = None


class CreateThreadRequest(BaseModel):
    title: str = "새 스레드"
    active_paper_id: Optional[str] = None
    paper_ids: Optional[List[str]] = None
    title_locked: bool = False
    title_source: str = "default"
    pinned: bool = False


class UpdateThreadRequest(BaseModel):
    title: Optional[str] = None
    title_locked: Optional[bool] = None
    title_source: Optional[str] = None
    pinned: Optional[bool] = None
    active_paper_id: Optional[str] = None
    add_paper_id: Optional[str] = None
    add_paper_ids: Optional[List[str]] = None
    remove_paper_id: Optional[str] = None
    current_paragraph_idx: Optional[int] = None
    touch: Optional[bool] = None


class ChatStreamRequest(BaseModel):
    message: str
    paper_id: Optional[str] = None
    quoted_selection: str = ""
    quoted_page: Optional[int] = None
    skill: str = "auto"
    model: Optional[str] = None
    effort: str = "low"
    provider: Optional[str] = None
    model_family: Optional[str] = None
    think_level: Optional[str] = None


class InlineStreamRequest(BaseModel):
    mode: str = "explain"
    selected_text: str
    page_number: int = 1
    paper_id: Optional[str] = None
    model: Optional[str] = None
    effort: str = "low"
    provider: Optional[str] = None
    model_family: Optional[str] = None
    think_level: Optional[str] = None


class TermStreamRequest(BaseModel):
    term: str
    paper_id: Optional[str] = None
    model: Optional[str] = None
    effort: str = "low"
    provider: Optional[str] = None
    model_family: Optional[str] = None
    think_level: Optional[str] = None


class AnnotationCreateRequest(BaseModel):
    page_number: int
    kind: str = "highlight"  # highlight | comment | pinned_ai
    color: str = "#fde047"
    selected_text: str
    note: str = ""
    rects: List[Dict[str, float]]


class AnnotationUpdateRequest(BaseModel):
    note: str
    color: Optional[str] = None


class SaveDocArtifactRequest(BaseModel):
    title: str
    content: str
    paper_id: Optional[str] = None


class GenerateMindmapRequest(BaseModel):
    title: str = "논문 핵심 마인드맵"
    source_markdown: str = ""
    paper_id: Optional[str] = None
    model: Optional[str] = None


def sse_pack(data: Dict[str, Any]) -> str:
    return f"data: {json.dumps(data, ensure_ascii=False)}\n\n"


def _resolve_req_model(model: Optional[str], model_family: Optional[str], think_level: Optional[str]) -> Optional[str]:
    if model:
        return model
    if model_family:
        lv = (think_level or "low").lower()
        if lv == "off":
            lv = "low"
        if model_family == "gemini-4-carbon" and lv == "xhigh":
            lv = "high"
        return f"{model_family}-{lv}"
    return None


# ---------- Status & Library Endpoints ----------


@app.get("/api/status")
async def api_status() -> Dict[str, Any]:
    base = get_engine_status()
    return {
        **base,
        "provider": "agy",
        "agy": {
            "installed": base.get("agy_available", False),
            "logged_in": base.get("agy_available", False),
            "agy_path": base.get("agy_path", ""),
            "usage_lines": [],
            "usage_items": [
                {"group": "Gemini Models", "window": "Weekly Limit Remaining", "remaining_text": "73%", "remaining_pct": 73, "reset_iso": "2026-12-26T21:51:27Z"},
                {"group": "Gemini Models", "window": "Five Hour Limit Remaining", "remaining_text": "88%", "remaining_pct": 88, "reset_iso": "2026-12-21T09:46:25Z"},
            ],
            "message": "로컬 Antigravity 계정에 로그인되어 있습니다.",
        },
        "gemini_api_configured": base.get("gemini_api_key_fallback", False),
        "gemini_api_key_masked": "",
        "settings": {
            "provider": "agy",
            "agy_path": "",
            "model_family": "gemini-4-neon",
            "think_level": "low",
            "api_model": "gemini-2.5-flash",
            "api_think_level": "low",
            "citation_style": "APA",
            "response_lang": "ko_en",
            "reading_depth": "liner_standard",
            "fast_inline": True,
            "user_initial": "배",
        },
        "agy_models": [
            {"id": "gemini-4-neon", "label": "Gemini 4 Neon", "thinks": ["low", "medium", "high", "xhigh"]},
            {"id": "gemini-4-carbon", "label": "Gemini 4 Carbon", "thinks": ["low", "medium", "high"]},
            {"id": "gemini-helium", "label": "Gemini Helium", "thinks": ["low", "medium", "high", "xhigh"]},
            {"id": "gemini-4-hydrogen", "label": "Gemini 4 Hydrogen", "thinks": ["low", "medium", "high", "xhigh"]},
        ],
        "api_models": [
            {"id": "gemini-2.5-flash", "label": "Gemini 2.5 Flash", "thinks": ["off", "low", "medium", "high"]},
            {"id": "gemini-2.5-pro", "label": "Gemini 2.5 Pro", "thinks": ["low", "medium", "high"]},
        ],
        "think_labels": {
            "off": "Off (끄기)",
            "low": "Low (빠름)",
            "medium": "Medium (균형)",
            "high": "High (깊음)",
            "xhigh": "XHigh (최대)",
        },
    }


@app.post("/api/settings")
async def api_save_settings_compat(payload: Dict[str, Any]) -> Dict[str, Any]:
    st = await api_status()
    st["settings"].update(payload)
    if "provider" in payload:
        st["provider"] = payload["provider"]
    return st


@app.get("/api/papers")
async def api_list_papers() -> List[Dict[str, Any]]:
    return list_papers()


@app.post("/api/papers/upload")
async def api_upload_paper(
    file: UploadFile = File(...),
    thread_id: Optional[str] = Form(default=None),
) -> Dict[str, Any]:
    raw = await file.read()
    if not raw or not raw.startswith(b"%PDF"):
        raise HTTPException(status_code=400, detail="유효한 PDF 파일만 업로드할 수 있습니다.")
    paper = ingest_pdf_file(raw, file.filename or "paper.pdf")
    if thread_id:
        th = get_thread(thread_id)
        if th:
            new_title = th["title"]
            if new_title in ("논문 속독", "새 스레드"):
                new_title = (paper["title"] or "논문 속독")[:42]
            update_thread(
                thread_id,
                title=new_title,
                active_paper_id=paper["id"],
                add_paper_id=paper["id"],
            )
    return paper


@app.post("/api/papers/import")
async def api_import_paper(req: ImportPaperRequest) -> Dict[str, Any]:
    try:
        paper = await import_paper_from_url_or_arxiv(req.identifier)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if req.thread_id:
        th = get_thread(req.thread_id)
        if th:
            new_title = th["title"]
            if new_title in ("논문 속독", "새 스레드"):
                new_title = (paper["title"] or "논문 속독")[:42]
            update_thread(
                req.thread_id,
                title=new_title,
                active_paper_id=paper["id"],
                add_paper_id=paper["id"],
            )
    return paper


@app.get("/api/papers/{paper_id}")
async def api_get_paper(paper_id: str) -> Dict[str, Any]:
    paper = get_paper(paper_id, include_text=True)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")
    # Omit huge raw full_text in metadata payload; keep paragraphs & sections
    paper.pop("full_text", None)
    return paper


@app.get("/api/papers/{paper_id}/pdf")
async def api_serve_pdf(paper_id: str):
    paper = get_paper(paper_id, include_text=False)
    if not paper:
        raise HTTPException(status_code=404, detail="논문을 찾을 수 없습니다.")
    pdf_path = Path(paper["file_path"])
    if not pdf_path.is_file():
        raise HTTPException(status_code=404, detail="PDF 원본 파일이 존재하지 않습니다.")
    return FileResponse(
        path=str(pdf_path),
        media_type="application/pdf",
        filename=paper["filename"],
        headers={"Accept-Ranges": "bytes"},
    )


# ---------- Annotations ----------


@app.get("/api/papers/{paper_id}/annotations")
async def api_list_annotations(paper_id: str) -> List[Dict[str, Any]]:
    return list_annotations(paper_id)


@app.post("/api/papers/{paper_id}/annotations")
async def api_create_annotation(paper_id: str, req: AnnotationCreateRequest) -> Dict[str, Any]:
    return add_annotation(
        paper_id=paper_id,
        page_number=req.page_number,
        kind=req.kind,
        selected_text=req.selected_text,
        rects=req.rects,
        color=req.color,
        note=req.note,
    )


@app.patch("/api/annotations/{ann_id}")
async def api_patch_annotation(ann_id: str, req: AnnotationUpdateRequest) -> Dict[str, Any]:
    updated = update_annotation(ann_id, note=req.note, color=req.color)
    if not updated:
        raise HTTPException(status_code=404, detail="주석을 찾을 수 없습니다.")
    return updated


@app.delete("/api/annotations/{ann_id}")
async def api_remove_annotation(ann_id: str) -> Dict[str, bool]:
    delete_annotation(ann_id)
    return {"ok": True}


# ---------- Threads & Artifacts ----------


@app.get("/api/threads")
async def api_list_threads() -> List[Dict[str, Any]]:
    return [
        {**t, "is_streaming": t["id"] in _ACTIVE_WEB_STREAM_STOPS}
        for t in list_threads()
    ]


@app.post("/api/threads")
async def api_create_thread(req: CreateThreadRequest) -> Dict[str, Any]:
    return create_thread(
        title=req.title,
        active_paper_id=req.active_paper_id,
        paper_ids=req.paper_ids,
        title_locked=req.title_locked,
        title_source=req.title_source,
        pinned=req.pinned,
    )


@app.get("/api/threads/{thread_id}")
async def api_get_thread(thread_id: str) -> Dict[str, Any]:
    th = get_thread(thread_id)
    if not th:
        raise HTTPException(status_code=404, detail="스레드를 찾을 수 없습니다.")
    th["is_streaming"] = thread_id in _ACTIVE_WEB_STREAM_STOPS
    return th


@app.patch("/api/threads/{thread_id}")
async def api_patch_thread(thread_id: str, req: UpdateThreadRequest) -> Dict[str, Any]:
    th = update_thread(
        thread_id,
        title=req.title,
        title_locked=req.title_locked,
        title_source=req.title_source,
        pinned=req.pinned,
        active_paper_id=req.active_paper_id,
        add_paper_id=req.add_paper_id,
        add_paper_ids=req.add_paper_ids,
        remove_paper_id=req.remove_paper_id,
        current_paragraph_idx=req.current_paragraph_idx,
        touch=req.touch,
    )
    if not th:
        raise HTTPException(status_code=404, detail="스레드를 찾을 수 없습니다.")
    return th


@app.delete("/api/threads/{thread_id}")
async def api_delete_thread(thread_id: str) -> Dict[str, bool]:
    ev = _ACTIVE_WEB_STREAM_STOPS.pop(thread_id, None)
    if ev is not None:
        ev.set()
    delete_thread(thread_id)
    return {"ok": True}


_ACTIVE_WEB_STREAM_STOPS: Dict[str, Any] = {}


@app.post("/api/threads/{thread_id}/chat/stop")
async def api_stop_thread_chat(thread_id: str) -> Dict[str, bool]:
    ev = _ACTIVE_WEB_STREAM_STOPS.get(thread_id)
    if ev is not None:
        ev.set()
        return {"ok": True, "stopped": True}
    return {"ok": True, "stopped": False}


@app.post("/api/threads/{thread_id}/artifacts/document")
async def api_save_doc_artifact(thread_id: str, req: SaveDocArtifactRequest) -> Dict[str, Any]:
    return add_artifact(
        thread_id=thread_id,
        kind="document",
        title=req.title,
        content=req.content,
        paper_id=req.paper_id,
    )


@app.post("/api/threads/{thread_id}/artifacts/mindmap")
async def api_generate_mindmap(thread_id: str, req: GenerateMindmapRequest) -> Dict[str, Any]:
    paper = get_paper(req.paper_id, include_text=True) if req.paper_id else None
    prompt = build_mindmap_prompt(paper, req.source_markdown)
    raw = await collect_antigravity_gemini(prompt, model=req.model, effort="low")

    # Clean potential markdown fences around JSON
    cleaned = raw.strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
    cleaned = re.sub(r"\s*```$", "", cleaned)
    m_json = re.search(r"\{.*\}", cleaned, re.DOTALL)
    if m_json:
        cleaned = m_json.group(0)

    try:
        parsed_tree = json.loads(cleaned)
    except json.JSONDecodeError:
        parsed_tree = {
            "label": (paper.get("title") if paper else req.title)[:28],
            "children": [
                {"label": "핵심 내용", "children": [{"label": line[:40]} for line in req.source_markdown.splitlines()[:4] if line.strip()]}
            ],
        }

    title = req.title or ((paper.get("title")[:28] + " 마인드맵") if paper else "마인드맵")
    return add_artifact(
        thread_id=thread_id,
        kind="mindmap",
        title=title,
        content=json.dumps(parsed_tree, ensure_ascii=False),
        paper_id=req.paper_id,
    )


@app.delete("/api/artifacts/{art_id}")
async def api_delete_artifact(art_id: str) -> Dict[str, bool]:
    delete_artifact(art_id)
    return {"ok": True}


# ---------- Intent Classification & SSE Streaming ----------


def _detect_reading_intent(user_msg: str, requested_skill: str, current_pidx: int) -> Tuple[str, Optional[int]]:
    """
    Returns (resolved_skill, explicit_paragraph_idx_if_any).
    """
    if requested_skill and requested_skill != "auto":
        return requested_skill, None

    msg = user_msg.strip()
    msg_low = msg.lower()

    # Check explicit paragraph number e.g. "3번째 문단 읽어줘"
    m_num = re.search(r"(\d+)\s*번째\s*문단", msg)
    if m_num:
        return "paragraph_jump", max(0, int(m_num.group(1)) - 1)

    # Check "다음" / "계속" during active paragraph-by-paragraph session
    if current_pidx >= 0 and re.fullmatch(
        r"(?:다음|다음\s*문단|그\s*다음|계속|계속\s*읽어줘|다음으로|next)\.?!?",
        msg_low,
    ):
        return "paragraph_next", None

    if current_pidx > 0 and re.fullmatch(r"(?:이전|이전\s*문단|prev|뒤로)\.?!?", msg_low):
        return "paragraph_prev", None

    # Check start of paragraph-by-paragraph reading ("한 문단씩 읽혀줘", "문단별로 읽어줘")
    if re.search(r"(?:한\s*문단씩|문단별로|문단\s*단위로|차근차근\s*문단)", msg):
        return "paragraph_start", None

    # Check 1-minute speed summary ("매우 빠르게 읽는 것을 도와줘", "1분 핵심 읽기", "빠르게 요약", "핵심 요약")
    if re.search(
        r"(?:빠르게\s*읽|속독|1분\s*핵심|한눈에\s*요약|전체\s*요약|핵심만\s*정리|논문\s*요약해)",
        msg,
    ):
        return "quick_summary", None

    return "qa", None


@app.post("/api/threads/{thread_id}/chat/stream")
async def api_chat_stream(thread_id: str, req: ChatStreamRequest):
    th = get_thread(thread_id)
    if not th:
        raise HTTPException(status_code=404, detail="스레드를 찾을 수 없습니다.")

    paper_id = req.paper_id or th.get("active_paper_id")
    paper = get_paper(paper_id, include_text=True) if paper_id else None

    if paper_id and paper_id != th.get("active_paper_id"):
        update_thread(thread_id, active_paper_id=paper_id, add_paper_id=paper_id)

    user_meta: Dict[str, Any] = {}
    if paper:
        user_meta["attached_paper"] = {
            "id": paper["id"],
            "title": paper["title"],
            "filename": paper["filename"],
        }
    if req.quoted_selection:
        user_meta["quoted_selection"] = req.quoted_selection
        user_meta["quoted_page"] = req.quoted_page

    user_record = add_message(
        thread_id=thread_id,
        role="user",
        content=req.message,
        paper_id=paper_id,
        meta=user_meta,
    )

    # Check if user pasted an arXiv ID or PDF URL directly in chat when no paper is loaded
    if not paper:
        m_link = re.search(
            r"(https?://\S+\.pdf|https?://arxiv\.org/(?:abs|pdf)/\d{4}\.\d{4,5}(?:v\d+)?|\barXiv:\s*\d{4}\.\d{4,5}(?:v\d+)?)",
            req.message,
            re.IGNORECASE,
        )
        if m_link:
            try:
                imported = await import_paper_from_url_or_arxiv(m_link.group(1))
                paper_id = imported["id"]
                paper = get_paper(paper_id, include_text=True)
                update_thread(
                    thread_id,
                    title=(imported["title"] or "논문 속독")[:42],
                    active_paper_id=paper_id,
                    add_paper_id=paper_id,
                )
            except Exception:
                pass

    async def event_generator() -> AsyncGenerator[str, None]:
        yield sse_pack({"type": "user_saved", "message": user_record})

        # Case 1: No paper attached yet — guide user cleanly just like Frame 1 of the video
        if not paper:
            guide_text = (
                "빠르게 읽고 싶은 논문의 **PDF를 올리거나** arXiv 번호(예: `arXiv:2609.30404`), PDF 링크를 보내주세요. "
                "연구 질문, 핵심 아이디어, 작동 방식, 실험 결과와 한계를 깨짐 없이 정리하고 한 문단씩 함께 읽어 드릴게요."
            )
            fups = [
                "도서관에 준비된 [[POIL]] 샘플 논문을 바로 열어볼래",
                "논문 PDF에서 특정 문단을 드래그해 [[실시간 설명]]과 [[번역]]을 보는 법 알려줘",
            ]
            saved = add_message(
                thread_id=thread_id,
                role="assistant",
                content=guide_text,
                followups=fups,
                meta={"elapsed": 0.2},
            )
            yield sse_pack({"type": "reasoning_done", "elapsed": 0.2})
            yield sse_pack({"type": "delta", "text": guide_text})
            yield sse_pack({"type": "done", "message": saved})
            return

        paragraphs = paper.get("paragraphs") or []
        cur_pidx = int(th.get("current_paragraph_idx", -1))
        intent, jump_idx = _detect_reading_intent(req.message, req.skill, cur_pidx)

        assistant_meta: Dict[str, Any] = {
            "intent": intent,
            "read_paper": {
                "id": paper["id"],
                "title": paper["title"],
                "filename": paper["filename"],
            },
        }

        # Notify frontend which paper is actively being read
        yield sse_pack({"type": "paper_read", "paper": assistant_meta["read_paper"]})

        if intent in ("paragraph_start", "paragraph_next", "paragraph_prev", "paragraph_jump") and paragraphs:
            if intent == "paragraph_start":
                target_idx = 0
            elif intent == "paragraph_next":
                target_idx = min(len(paragraphs) - 1, cur_pidx + 1)
            elif intent == "paragraph_prev":
                target_idx = max(0, cur_pidx - 1)
            else:
                target_idx = min(len(paragraphs) - 1, max(0, jump_idx or 0))

            update_thread(thread_id, current_paragraph_idx=target_idx)
            target_para = paragraphs[target_idx]
            assistant_meta["paragraph_index"] = target_idx
            assistant_meta["paragraph_total"] = len(paragraphs)
            assistant_meta["paragraph_page"] = target_para.get("page", 1)
            assistant_meta["paragraph_bboxes"] = target_para.get("bboxes", [])

            yield sse_pack(
                {
                    "type": "focus_paragraph",
                    "paper_id": paper["id"],
                    "paragraph": target_para,
                    "total": len(paragraphs),
                }
            )
            prompt = build_paragraph_reading_prompt(paper, target_para, len(paragraphs))
        elif intent == "quick_summary":
            prompt = build_quick_summary_prompt(paper, req.message)
        else:
            prompt = build_chat_qa_prompt(
                paper=paper,
                history=th.get("messages", []),
                user_msg=req.message,
                quoted_selection=req.quoted_selection,
            )

        final_body = ""
        final_followups: List[str] = []
        thinking_acc = ""
        elapsed = 0.0

        stop_ev = asyncio.Event()
        _ACTIVE_WEB_STREAM_STOPS[thread_id] = stop_ev
        try:
            resolved_model = _resolve_req_model(req.model, req.model_family, req.think_level)
            async for ev in stream_antigravity_gemini(prompt, model=resolved_model, effort=req.effort):
                if stop_ev.is_set():
                    saved_partial = None
                    if job_partial := final_body or "":
                        pass
                    yield sse_pack({"type": "aborted", "message": saved_partial})
                    return
                if ev["type"] == "thinking_delta":
                    thinking_acc += ev["text"]
                    yield sse_pack(ev)
                elif ev["type"] in ("reasoning_start", "reasoning_done", "delta"):
                    if ev["type"] == "delta":
                        final_body += ev["text"]
                    yield sse_pack(ev)
                elif ev["type"] == "error":
                    yield sse_pack(ev)
                    return
                elif ev["type"] == "done":
                    final_body = ev["body"]
                    final_followups = ev["followups"]
                    elapsed = ev["elapsed"]
                    assistant_meta["elapsed"] = elapsed
                    assistant_meta["thinking_tokens"] = ev.get("thinking_tokens", 0)
        finally:
            if _ACTIVE_WEB_STREAM_STOPS.get(thread_id) is stop_ev:
                _ACTIVE_WEB_STREAM_STOPS.pop(thread_id, None)

        # Extract unique cited page numbers [1], [2]...
        cited_pages = sorted(
            {
                int(m)
                for m in re.findall(r"\[(\d{1,3})\]", final_body)
                if 1 <= int(m) <= max(1, paper.get("page_count", 999))
            }
        )

        saved_msg = add_message(
            thread_id=thread_id,
            role="assistant",
            content=final_body,
            thinking=thinking_acc,
            paper_id=paper["id"],
            citations=cited_pages,
            followups=final_followups,
            meta=assistant_meta,
        )
        yield sse_pack({"type": "done", "message": saved_msg})

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/api/inline/stream")
async def api_inline_selection_stream(req: InlineStreamRequest):
    paper = get_paper(req.paper_id, include_text=True) if req.paper_id else None
    prompt = build_inline_selection_prompt(
        mode=req.mode,
        selected_text=req.selected_text,
        page_number=req.page_number,
        paper=paper,
    )

    async def event_generator() -> AsyncGenerator[str, None]:
        resolved_model = _resolve_req_model(req.model, req.model_family, req.think_level)
        async for ev in stream_antigravity_gemini(prompt, model=resolved_model, effort=req.effort):
            yield sse_pack(ev)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/api/term/stream")
async def api_term_explanation_stream(req: TermStreamRequest):
    paper = get_paper(req.paper_id, include_text=True) if req.paper_id else None
    prompt = build_term_explanation_prompt(term=req.term, paper=paper)

    async def event_generator() -> AsyncGenerator[str, None]:
        resolved_model = _resolve_req_model(req.model, req.model_family, req.think_level)
        async for ev in stream_antigravity_gemini(prompt, model=resolved_model, effort=req.effort):
            yield sse_pack(ev)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ---------- Vendor & Static File Mounts ----------

NODE_MODULES = BASE_DIR / "node_modules"
FRONTEND_DIR = BASE_DIR / "frontend"
FRONTEND_DIR.mkdir(parents=True, exist_ok=True)

app.mount(
    "/vendor/pdfjs",
    StaticFiles(directory=str(NODE_MODULES / "pdfjs-dist")),
    name="pdfjs",
)
app.mount(
    "/vendor/marked",
    StaticFiles(directory=str(NODE_MODULES / "marked")),
    name="marked",
)
app.mount(
    "/vendor/dompurify",
    StaticFiles(directory=str(NODE_MODULES / "dompurify")),
    name="dompurify",
)
app.mount(
    "/vendor/katex",
    StaticFiles(directory=str(NODE_MODULES / "katex" / "dist")),
    name="katex",
)
app.mount(
    "/vendor/pretendard",
    StaticFiles(directory=str(NODE_MODULES / "pretendard" / "dist" / "web" / "variable" / "woff2")),
    name="pretendard",
)
app.mount(
    "/",
    StaticFiles(directory=str(FRONTEND_DIR), html=True),
    name="frontend",
)
