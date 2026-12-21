import json
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
PAPERS_DIR = DATA_DIR / "papers"
DB_PATH = DATA_DIR / "scholinar.db"

DATA_DIR.mkdir(parents=True, exist_ok=True)
PAPERS_DIR.mkdir(parents=True, exist_ok=True)


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA foreign_keys=ON;")
    return conn


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS papers (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                authors TEXT DEFAULT '',
                year TEXT DEFAULT '',
                filename TEXT NOT NULL,
                file_path TEXT NOT NULL,
                page_count INTEGER DEFAULT 0,
                full_text TEXT DEFAULT '',
                paragraphs_json TEXT DEFAULT '[]',
                sections_json TEXT DEFAULT '[]',
                created_at REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS threads (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                active_paper_id TEXT,
                paper_ids_json TEXT DEFAULT '[]',
                current_paragraph_idx INTEGER DEFAULT -1,
                agy_conversation_id TEXT,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL,
                FOREIGN KEY (active_paper_id) REFERENCES papers(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS messages (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                thinking TEXT DEFAULT '',
                paper_id TEXT,
                citations_json TEXT DEFAULT '[]',
                followups_json TEXT DEFAULT '[]',
                meta_json TEXT DEFAULT '{}',
                created_at REAL NOT NULL,
                FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS annotations (
                id TEXT PRIMARY KEY,
                paper_id TEXT NOT NULL,
                page_number INTEGER NOT NULL,
                kind TEXT NOT NULL, -- 'highlight' | 'comment' | 'pinned_ai'
                color TEXT DEFAULT '#fde047',
                selected_text TEXT NOT NULL,
                note TEXT DEFAULT '',
                rects_json TEXT NOT NULL, -- normalized [0..1] rects [{left, top, width, height}]
                created_at REAL NOT NULL,
                FOREIGN KEY (paper_id) REFERENCES papers(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS artifacts (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL,
                paper_id TEXT,
                kind TEXT NOT NULL, -- 'document' | 'mindmap'
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at REAL NOT NULL,
                FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
            );
            """
        )


def create_paper_record(
    *,
    paper_id: str,
    title: str,
    authors: str,
    year: str,
    filename: str,
    file_path: str,
    page_count: int,
    full_text: str,
    paragraphs: List[Dict[str, Any]],
    sections: List[Dict[str, Any]],
) -> Dict[str, Any]:
    now = time.time()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO papers (
                id, title, authors, year, filename, file_path,
                page_count, full_text, paragraphs_json, sections_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                paper_id,
                title,
                authors,
                year,
                filename,
                file_path,
                page_count,
                full_text,
                json.dumps(paragraphs, ensure_ascii=False),
                json.dumps(sections, ensure_ascii=False),
                now,
            ),
        )
    return get_paper(paper_id, include_text=False)  # type: ignore


def get_paper(paper_id: str, include_text: bool = True) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
        if not row:
            return None
        d = dict(row)
        d["paragraphs"] = json.loads(d.pop("paragraphs_json") or "[]")
        d["sections"] = json.loads(d.pop("sections_json") or "[]")
        if not include_text:
            d.pop("full_text", None)
            d["paragraph_count"] = len(d["paragraphs"])
            d.pop("paragraphs", None)
        return d


def list_papers() -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, title, authors, year, filename, page_count, created_at FROM papers ORDER BY created_at DESC"
        ).fetchall()
        return [dict(r) for r in rows]


def create_thread(title: str = "논문 속독", active_paper_id: Optional[str] = None) -> Dict[str, Any]:
    thread_id = str(uuid.uuid4())
    now = time.time()
    paper_ids = [active_paper_id] if active_paper_id else []
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO threads (
                id, title, active_paper_id, paper_ids_json,
                current_paragraph_idx, created_at, updated_at
            ) VALUES (?, ?, ?, ?, -1, ?, ?)
            """,
            (thread_id, title, active_paper_id, json.dumps(paper_ids), now, now),
        )
    return get_thread(thread_id)  # type: ignore


def get_thread(thread_id: str) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM threads WHERE id = ?", (thread_id,)).fetchone()
        if not row:
            return None
        d = dict(row)
        d["paper_ids"] = json.loads(d.pop("paper_ids_json") or "[]")
        msgs = conn.execute(
            "SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at ASC",
            (thread_id,),
        ).fetchall()
        d["messages"] = []
        for m in msgs:
            md = dict(m)
            md["citations"] = json.loads(md.pop("citations_json") or "[]")
            md["followups"] = json.loads(md.pop("followups_json") or "[]")
            md["meta"] = json.loads(md.pop("meta_json") or "{}")
            d["messages"].append(md)

        arts = conn.execute(
            "SELECT * FROM artifacts WHERE thread_id = ? ORDER BY created_at DESC",
            (thread_id,),
        ).fetchall()
        d["artifacts"] = [dict(a) for a in arts]

        papers = []
        for pid in d["paper_ids"]:
            p = get_paper(pid, include_text=False)
            if p:
                papers.append(p)
        d["papers"] = papers
        return d


def list_threads() -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, title, active_paper_id, paper_ids_json, current_paragraph_idx, created_at, updated_at FROM threads ORDER BY updated_at DESC"
        ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["paper_ids"] = json.loads(d.pop("paper_ids_json") or "[]")
            out.append(d)
        return out


def update_thread(
    thread_id: str,
    *,
    title: Optional[str] = None,
    active_paper_id: Optional[str] = None,
    add_paper_id: Optional[str] = None,
    current_paragraph_idx: Optional[int] = None,
    agy_conversation_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM threads WHERE id = ?", (thread_id,)).fetchone()
        if not row:
            return None
        cur = dict(row)
        paper_ids = json.loads(cur.get("paper_ids_json") or "[]")
        if add_paper_id and add_paper_id not in paper_ids:
            paper_ids.append(add_paper_id)
        if active_paper_id and active_paper_id not in paper_ids:
            paper_ids.append(active_paper_id)

        new_title = title if title is not None else cur["title"]
        new_active = active_paper_id if active_paper_id is not None else cur["active_paper_id"]
        new_pidx = (
            current_paragraph_idx
            if current_paragraph_idx is not None
            else cur["current_paragraph_idx"]
        )
        new_agy_cid = (
            agy_conversation_id
            if agy_conversation_id is not None
            else cur["agy_conversation_id"]
        )
        now = time.time()
        conn.execute(
            """
            UPDATE threads
            SET title = ?, active_paper_id = ?, paper_ids_json = ?,
                current_paragraph_idx = ?, agy_conversation_id = ?, updated_at = ?
            WHERE id = ?
            """,
            (
                new_title,
                new_active,
                json.dumps(paper_ids),
                new_pidx,
                new_agy_cid,
                now,
                thread_id,
            ),
        )
    return get_thread(thread_id)


def delete_thread(thread_id: str) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM threads WHERE id = ?", (thread_id,))


def add_message(
    *,
    thread_id: str,
    role: str,
    content: str,
    thinking: str = "",
    paper_id: Optional[str] = None,
    citations: Optional[List[Any]] = None,
    followups: Optional[List[str]] = None,
    meta: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    msg_id = str(uuid.uuid4())
    now = time.time()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO messages (
                id, thread_id, role, content, thinking, paper_id,
                citations_json, followups_json, meta_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                msg_id,
                thread_id,
                role,
                content,
                thinking,
                paper_id,
                json.dumps(citations or [], ensure_ascii=False),
                json.dumps(followups or [], ensure_ascii=False),
                json.dumps(meta or {}, ensure_ascii=False),
                now,
            ),
        )
        conn.execute("UPDATE threads SET updated_at = ? WHERE id = ?", (now, thread_id))
    return {
        "id": msg_id,
        "thread_id": thread_id,
        "role": role,
        "content": content,
        "thinking": thinking,
        "paper_id": paper_id,
        "citations": citations or [],
        "followups": followups or [],
        "meta": meta or {},
        "created_at": now,
    }


def list_annotations(paper_id: str) -> List[Dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM annotations WHERE paper_id = ? ORDER BY page_number ASC, created_at ASC",
            (paper_id,),
        ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            d["rects"] = json.loads(d.pop("rects_json") or "[]")
            out.append(d)
        return out


def add_annotation(
    *,
    paper_id: str,
    page_number: int,
    kind: str,
    selected_text: str,
    rects: List[Dict[str, float]],
    color: str = "#fde047",
    note: str = "",
) -> Dict[str, Any]:
    ann_id = str(uuid.uuid4())
    now = time.time()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO annotations (
                id, paper_id, page_number, kind, color,
                selected_text, note, rects_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                ann_id,
                paper_id,
                page_number,
                kind,
                color,
                selected_text,
                note,
                json.dumps(rects),
                now,
            ),
        )
    return {
        "id": ann_id,
        "paper_id": paper_id,
        "page_number": page_number,
        "kind": kind,
        "color": color,
        "selected_text": selected_text,
        "note": note,
        "rects": rects,
        "created_at": now,
    }


def update_annotation(ann_id: str, note: str, color: Optional[str] = None) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM annotations WHERE id = ?", (ann_id,)).fetchone()
        if not row:
            return None
        new_color = color if color is not None else row["color"]
        conn.execute(
            "UPDATE annotations SET note = ?, color = ? WHERE id = ?",
            (note, new_color, ann_id),
        )
        updated = dict(conn.execute("SELECT * FROM annotations WHERE id = ?", (ann_id,)).fetchone())
        updated["rects"] = json.loads(updated.pop("rects_json") or "[]")
        return updated


def delete_annotation(ann_id: str) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM annotations WHERE id = ?", (ann_id,))


def add_artifact(
    *,
    thread_id: str,
    kind: str,
    title: str,
    content: str,
    paper_id: Optional[str] = None,
) -> Dict[str, Any]:
    art_id = str(uuid.uuid4())
    now = time.time()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO artifacts (id, thread_id, paper_id, kind, title, content, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (art_id, thread_id, paper_id, kind, title, content, now),
        )
    return {
        "id": art_id,
        "thread_id": thread_id,
        "paper_id": paper_id,
        "kind": kind,
        "title": title,
        "content": content,
        "created_at": now,
    }


def delete_artifact(art_id: str) -> None:
    with get_conn() as conn:
        conn.execute("DELETE FROM artifacts WHERE id = ?", (art_id,))
