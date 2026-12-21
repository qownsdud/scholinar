import re
import unicodedata
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx
import pymupdf

from .database import PAPERS_DIR, create_paper_record


SECTION_HEADING_RE = re.compile(
    r"^(?:"
    r"Abstract|"
    r"(?:[IVXLCDM]+\.|[0-9]+(?:\.[0-9]+)*\.?)\s+[A-Z][A-Za-z0-9\s\-:,/()&]+|"
    r"(?:Acknowledgments?|References|Appendix|Conclusion|Introduction|Related Work|Method(?:ology)?|Experiments?|Discussion)s?"
    r")$",
    re.IGNORECASE,
)

ARXIV_STAMP_RE = re.compile(r"arXiv:\s*\d{4}\.\d{4,5}", re.IGNORECASE)
FOOTNOTE_START_RE = re.compile(
    r"^(?:[1-9∗*†‡]\s*(?:Department|School|Institute|College|University|Corresponding|Equal contribution|Work done))",
    re.IGNORECASE,
)


def normalize_academic_text(raw: str) -> str:
    """Losslessly normalize PDF ligatures, soft hyphens, and line-wrap hyphenation."""
    if not raw:
        return ""
    # Normalize Unicode ligatures (ﬁ -> fi, ﬂ -> fl, ﬀ -> ff, ﬃ -> ffi, ﬄ -> ffl)
    # while preserving mathematical symbols like ∗, ≤, ≥, ∈, ℝ, etc.
    ligature_map = {
        "\ufb00": "ff",
        "\ufb01": "fi",
        "\ufb02": "fl",
        "\ufb03": "ffi",
        "\ufb04": "ffl",
        "\u00ad": "",  # soft hyphen
        "\u0000": "",
    }
    for k, v in ligature_map.items():
        raw = raw.replace(k, v)

    # Heal hyphenated line breaks across word wraps (e.g. "imita-\ntion" -> "imitation")
    text = re.sub(r"([A-Za-z])-\s*\n\s*([a-z])", r"\1\2", raw)
    # Replace single line breaks inside a paragraph with spaces
    text = re.sub(r"\s*\n\s*", " ", text)
    text = re.sub(r"[ \t]{2,}", " ", text)
    return text.strip()


def _sort_blocks_two_column(blocks: List[Tuple], page_width: float) -> List[Tuple]:
    """
    Sort PyMuPDF text blocks into true academic reading order:
    1) Top full-width title/header blocks (spanning across center)
    2) Left column blocks top-to-bottom, then Right column blocks top-to-bottom
       (interleaved appropriately when full-width figures/tables bisect the page).
    """
    mid_x = page_width * 0.5
    clean_blocks = []
    for b in blocks:
        x0, y0, x1, y1, raw_text, block_no, block_type = b[:7]
        if block_type != 0:  # ignore pure image blocks
            continue
        txt = raw_text.strip()
        if not txt:
            continue
        # Skip rotated arXiv margin stamp on far left/right edge
        if (x1 < page_width * 0.09 or x0 > page_width * 0.91) and (y1 - y0) > 120:
            if ARXIV_STAMP_RE.search(txt):
                continue
        # Skip tiny isolated page numbers at very top or very bottom margin
        if re.fullmatch(r"\d{1,4}", txt) and (y0 < 42 or y1 > 750):
            continue
        clean_blocks.append(b)

    # Group into horizontal bands separated by full-width spanning blocks
    spanning_threshold = page_width * 0.56
    # Sort preliminarily by y0
    by_y = sorted(clean_blocks, key=lambda b: (round(b[1], 1), round(b[0], 1)))

    ordered: List[Tuple] = []
    left_col: List[Tuple] = []
    right_col: List[Tuple] = []

    def flush_columns() -> None:
        nonlocal left_col, right_col
        left_col.sort(key=lambda b: b[1])
        right_col.sort(key=lambda b: b[1])
        ordered.extend(left_col)
        ordered.extend(right_col)
        left_col = []
        right_col = []

    for b in by_y:
        x0, y0, x1, y1 = b[0], b[1], b[2], b[3]
        width = x1 - x0
        crosses_center = (x0 < mid_x - 35) and (x1 > mid_x + 35)
        if width >= spanning_threshold or crosses_center:
            flush_columns()
            ordered.append(b)
        else:
            center_x = 0.5 * (x0 + x1)
            if center_x < mid_x:
                left_col.append(b)
            else:
                right_col.append(b)

    flush_columns()
    return ordered


def extract_pdf_structure(pdf_path: Path, fallback_title: str = "") -> Dict[str, Any]:
    """
    Extract metadata, clean page-annotated full text, sections, and
    cross-column stitched paragraphs with normalized [0..1] bounding boxes.
    """
    doc = pymupdf.open(str(pdf_path))
    page_count = len(doc)
    meta = doc.metadata or {}

    raw_items: List[Dict[str, Any]] = []
    page_texts: List[str] = []
    detected_title = (meta.get("title") or "").strip()
    detected_authors = (meta.get("author") or "").strip()
    detected_year = ""

    # Year detection from creationDate / arXiv stamp / filename
    for candidate in [meta.get("creationDate", ""), fallback_title]:
        m_yr = re.search(r"(20[0-3]\d|19[89]\d)", candidate or "")
        if m_yr:
            detected_year = m_yr.group(1)
            break

    for pno in range(page_count):
        page = doc[pno]
        rect = page.rect
        pw, ph = float(rect.width or 612.0), float(rect.height or 792.0)

        full_raw_page = page.get_text("text") or ""
        if not detected_year:
            m_arxiv = re.search(r"arXiv:\s*(\d{2})\d{2}\.\d{4,5}", full_raw_page)
            if m_arxiv:
                detected_year = "20" + m_arxiv.group(1)
            else:
                m_yr2 = re.search(r"\b(20[1-3]\d)\b", full_raw_page[:1500])
                if m_yr2:
                    detected_year = m_yr2.group(1)

        blocks = page.get_text("blocks", sort=False)
        ordered_blocks = _sort_blocks_two_column(blocks, pw)

        p_lines: List[str] = []
        for idx_b, b in enumerate(ordered_blocks):
            x0, y0, x1, y1, raw_txt = b[0], b[1], b[2], b[3], b[4]
            norm_txt = normalize_academic_text(raw_txt)
            if not norm_txt:
                continue
            p_lines.append(norm_txt)
            norm_bbox = {
                "page": pno + 1,
                "left": round(max(0.0, x0 / pw), 4),
                "top": round(max(0.0, y0 / ph), 4),
                "width": round(min(1.0, (x1 - x0) / pw), 4),
                "height": round(min(1.0, (y1 - y0) / ph), 4),
            }
            raw_items.append(
                {
                    "page": pno + 1,
                    "text": norm_txt,
                    "bbox": norm_bbox,
                    "y0": y0,
                    "ph": ph,
                }
            )

        page_texts.append(f"[Page {pno + 1}]\n" + "\n\n".join(p_lines))

    doc.close()

    # Fallback title heuristic from Page 1 top blocks if PDF metadata lacks title
    if not detected_title and raw_items:
        top_candidates = [
            it["text"]
            for it in raw_items[:4]
            if it["page"] == 1 and len(it["text"]) < 180 and not it["text"].lower().startswith("abstract")
        ]
        if top_candidates:
            # Join 2-line split titles if the second line looks like title continuation
            if (
                len(top_candidates) >= 2
                and len(top_candidates[0]) < 95
                and len(top_candidates[1]) < 95
                and "," not in top_candidates[1]
            ):
                detected_title = f"{top_candidates[0]} {top_candidates[1]}".strip()
            else:
                detected_title = top_candidates[0]

    if not detected_title:
        detected_title = fallback_title or pdf_path.stem

    # Build structured sections & stitched reading-order paragraphs
    sections: List[Dict[str, Any]] = []
    paragraphs: List[Dict[str, Any]] = []
    current_section = "표지 및 초록"

    # Skip title/author lines on page 1 before Abstract / Section I when building reading paragraphs
    started_body = False
    for it in raw_items:
        txt = it["text"]
        page_num = it["page"]

        # Detect Abstract inline prefix ("Abstract— We present..." or "Abstract: ...")
        if re.match(r"^Abstract\s*[—–\-:\.]\s*", txt, re.IGNORECASE):
            started_body = True
            current_section = "초록 (Abstract)"
            sections.append({"title": current_section, "page": page_num})
            clean_abs = re.sub(r"^Abstract\s*[—–\-:\.]\s*", "", txt, flags=re.IGNORECASE).strip()
            paragraphs.append(
                {
                    "index": len(paragraphs),
                    "page": page_num,
                    "section": current_section,
                    "text": clean_abs or txt,
                    "bboxes": [it["bbox"]],
                }
            )
            continue

        # Detect standalone section headings
        if len(txt) < 90 and SECTION_HEADING_RE.match(txt):
            started_body = True
            if txt.lower() == "abstract":
                current_section = "초록 (Abstract)"
            else:
                current_section = txt
            sections.append({"title": current_section, "page": page_num})
            continue

        if not started_body:
            # Before Abstract/Section 1: skip short title/author header blocks on page 1
            if page_num == 1 and len(txt) < 220:
                continue
            started_body = True

        # Skip bottom-of-page affiliation footnotes & tiny figure labels from guided reading stream
        if page_num == 1 and FOOTNOTE_START_RE.match(txt) and it["y0"] > it["ph"] * 0.72:
            continue
        if len(txt) < 35 and not txt.endswith("."):
            continue
        # Skip figure/table captions from sequential body stitching (or keep if substantial, without merging)
        is_caption = bool(re.match(r"^(?:Fig(?:ure)?\.?|Table)\s+[IVX0-9]+", txt, re.IGNORECASE))

        # Check if previous paragraph split mid-sentence across column/page boundary
        if (
            paragraphs
            and not is_caption
            and not paragraphs[-1].get("_is_caption")
            and not re.search(r"[.?!:”\"'\])]$", paragraphs[-1]["text"])
            and re.match(r"^[a-z(]", txt)
        ):
            prev = paragraphs[-1]
            if prev["text"].endswith("-"):
                prev["text"] = prev["text"][:-1] + txt
            else:
                prev["text"] = prev["text"] + " " + txt
            prev["bboxes"].append(it["bbox"])
        else:
            paragraphs.append(
                {
                    "index": len(paragraphs),
                    "page": page_num,
                    "section": current_section,
                    "text": txt,
                    "bboxes": [it["bbox"]],
                    "_is_caption": is_caption,
                }
            )

    # Clean internal helper flags and re-index
    final_paragraphs = []
    for i, p in enumerate(paragraphs):
        p.pop("_is_caption", None)
        p["index"] = i
        final_paragraphs.append(p)

    # Fallback if unusual layout produced 0 body paragraphs
    if not final_paragraphs and raw_items:
        for i, it in enumerate(raw_items):
            final_paragraphs.append(
                {
                    "index": i,
                    "page": it["page"],
                    "section": "본문",
                    "text": it["text"],
                    "bboxes": [it["bbox"]],
                }
            )

    full_text = "\n\n".join(page_texts)
    return {
        "title": detected_title,
        "authors": detected_authors,
        "year": detected_year,
        "page_count": page_count,
        "full_text": full_text,
        "paragraphs": final_paragraphs,
        "sections": sections,
    }


def ingest_pdf_file(pdf_bytes: bytes, original_filename: str) -> Dict[str, Any]:
    paper_id = str(uuid.uuid4())
    safe_name = re.sub(r"[^\w.\-() \uac00-\ud7a3]+", "_", original_filename).strip() or "paper.pdf"
    if not safe_name.lower().endswith(".pdf"):
        safe_name += ".pdf"
    dest_path = PAPERS_DIR / f"{paper_id}_{safe_name}"
    dest_path.write_bytes(pdf_bytes)

    parsed = extract_pdf_structure(dest_path, fallback_title=Path(safe_name).stem)
    display_filename = safe_name
    if parsed["title"] and safe_name in ("paper.pdf", "arxiv.pdf") or re.fullmatch(r"\d{4}\.\d{4,5}(?:v\d+)?\.pdf", safe_name):
        yr_suffix = f" ({parsed['year']})" if parsed["year"] else ""
        clean_t = re.sub(r'[\\/:*?"<>|]+', "", parsed["title"]).strip()
        display_filename = f"{clean_t}{yr_suffix}.pdf"

    return create_paper_record(
        paper_id=paper_id,
        title=parsed["title"],
        authors=parsed["authors"],
        year=parsed["year"],
        filename=display_filename,
        file_path=str(dest_path),
        page_count=parsed["page_count"],
        full_text=parsed["full_text"],
        paragraphs=parsed["paragraphs"],
        sections=parsed["sections"],
    )


async def import_paper_from_url_or_arxiv(identifier: str) -> Dict[str, Any]:
    """
    Accepts an arXiv ID (e.g., '2609.30404' or 'arXiv:2609.30404v1'),
    an arXiv abs/pdf URL, a DOI URL, or any direct PDF URL, downloads it, and ingests it.
    """
    ident = identifier.strip()
    m_arxiv = re.search(r"(?:arxiv\.org/(?:abs|pdf)/|arxiv:\s*)?(\d{4}\.\d{4,5}(?:v\d+)?)", ident, re.IGNORECASE)
    if m_arxiv and ("arxiv" in ident.lower() or not ident.startswith("http")):
        arxiv_id = m_arxiv.group(1)
        url = f"https://arxiv.org/pdf/{arxiv_id}"
        filename = f"{arxiv_id}.pdf"
    elif ident.startswith("http://") or ident.startswith("https://"):
        url = ident
        filename = url.rstrip("/").split("/")[-1] or "paper.pdf"
        if not filename.lower().endswith(".pdf"):
            filename += ".pdf"
    else:
        raise ValueError("유효한 PDF URL 또는 arXiv 번호(예: 2609.30404)를 입력해 주세요.")

    async with httpx.AsyncClient(follow_redirects=True, timeout=45.0) as client:
        resp = await client.get(
            url,
            headers={"User-Agent": "Scholinar/1.0 (Academic PDF Reader)"},
        )
        resp.raise_for_status()
        content = resp.content
        if not content.startswith(b"%PDF"):
            raise ValueError("다운로드한 링크가 PDF 문서가 아닙니다. 직접 PDF 파일을 업로드하거나 PDF 링크를 입력해 주세요.")

    return ingest_pdf_file(content, filename)
