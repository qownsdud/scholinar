from typing import Any, Dict, List, Optional


BASE_SYSTEM_RULES = """당신은 학술 논문 독해를 돕는 전문 AI 리더 'Scholinar'입니다.
반드시 아래 원칙을 철저히 지키세요:
1. 일체 도구(파일 읽기, 터미널 실행, 웹 검색 등)를 호출하지 말고, 아래에 제공된 논문 텍스트와 문맥만을 바탕으로 즉시 답변하세요.
2. 답변 언어는 자연스럽고 명료한 한국어를 사용하세요(원문 전문 용어는 필요 시 괄호 안에 영문 병기).
3. 논문 본문에서 근거가 되는 페이지 번호는 문장 끝이나 구절 뒤에 `[1]`, `[2]` 형태의 숫자 인용 표기로 정확히 남기세요(예: `...로봇 학습 방법입니다 [1].`).
4. 답변 본문에서 핵심 학술 개념·기법·모델명(3~7개 내외)은 반드시 이중 대괄호 `[[용어]]`로 감싸세요(예: `[[POIL]]`, `[[기능 부위]]`, `[[멀티모달 거대언어모델]]`, `[[폐루프 제어]]`). 사용자가 클릭해 용어 해설을 볼 수 있게 렌더링됩니다. (단, 마크다운 제목 `#` 줄에는 `[[...]]`를 쓰지 마세요.)
5. 상투적인 인사말이나 서론 없이 첫 문장부터 곧바로 본론으로 들어가세요.
6. 답변의 맨 마지막에는 반드시 구분선 `---FOLLOWUPS---`를 단독 줄로 출력한 뒤, 사용자가 이어서 눌러볼 만한 심화 후속 질문 3개를 `- ` 목록으로 작성하세요. 후속 질문 안의 핵심 키워드도 `[[키워드]]`로 감싸세요.
"""


def build_quick_summary_prompt(paper: Dict[str, Any], user_msg: str = "") -> str:
    # Provide generous paper text (up to ~36,000 chars covering all pages)
    full_txt = (paper.get("full_text") or "")[:38000]
    title = paper.get("title") or paper.get("filename") or "논문"
    extra = f"\n사용자 추가 요청: {user_msg}\n" if user_msg else ""

    return f"""{BASE_SYSTEM_RULES}

[논문 정보]
제목: {title}
저자: {paper.get("authors") or "미상"}
페이지 수: {paper.get("page_count") or 1}
{extra}
[요청 작업: 논문 초고속 핵심 독해 ('1분 핵심 읽기')]
아래 형식을 정확히 지켜 논문의 핵심을 한눈에 들어오게 정리하세요:

**한 줄 요약:** (논문이 무엇을 제안하고 어떻게 작동하는지 한 문장으로 명료하게 요약. 핵심 용어 `[[용어]]` 표기 및 페이지 `[1]` 표기 포함)

### 1분 핵심 읽기
- **문제:** (기존 연구의 한계나 풀고자 하는 핵심 문제 `[페이지]`)
- **아이디어:** (이 논문이 제안하는 핵심 착안점과 표현 방식 `[페이지]`)
- **작동 방식:** (전체 파이프라인/알고리즘이 실제로 어떻게 작동하는지 `[페이지]`)
- **결과:** (시뮬레이션·실제 실험의 구체적 수치나 핵심 성과 `[페이지]`)
- **한계:** (실험 조건, 가정, 실패 사례 등 논문에서 드러난 한계 `[페이지]`)

**주의할 점:** (이론적 보장 범위나 해석 시 오해하면 안 되는 전제 조건 1~2문장 `[페이지]`)

---FOLLOWUPS---
- (이 논문의 핵심 메커니즘에 대한 심화 질문 1 - 핵심어 `[[...]]` 포함)
- (실험 결과나 한계·개선 방향에 대한 질문 2 - 핵심어 `[[...]]` 포함)
- (비교 연구나 응용 가능성에 대한 질문 3 - 핵심어 `[[...]]` 포함)

[논문 원문 텍스트]
{full_txt}
"""


ORDINAL_KO = [
    "첫 번째", "두 번째", "세 번째", "네 번째", "다섯 번째",
    "여섯 번째", "일곱 번째", "여덟 번째", "아홉 번째", "열 번째",
    "열한 번째", "열두 번째", "열세 번째", "열네 번째", "열다섯 번째",
]


def _ordinal_label(idx: int) -> str:
    if 0 <= idx < len(ORDINAL_KO):
        return f"{ORDINAL_KO[idx]} 문단"
    return f"{idx + 1}번째 문단"


def build_paragraph_reading_prompt(
    paper: Dict[str, Any],
    paragraph: Dict[str, Any],
    total_paragraphs: int,
) -> str:
    idx = int(paragraph.get("index", 0))
    page = int(paragraph.get("page", 1))
    section = paragraph.get("section") or "본문"
    para_text = paragraph.get("text") or ""
    ord_label = _ordinal_label(idx)
    has_next = (idx + 1) < total_paragraphs

    # Short paper abstract/intro context so terms make sense
    abstract_ctx = ""
    paras = paper.get("paragraphs") or []
    if paras and idx > 0:
        abstract_ctx = f"\n[참고: 논문 초록 요약 문맥]\n{paras[0].get('text', '')[:900]}\n"

    next_guide = (
        '마지막 줄(구분선 직전)에는 반드시 빈 줄 후 `계속하려면 "다음"이라고 말씀해 주세요.`라고 안내하세요.'
        if has_next
        else "마지막 줄(구분선 직전)에는 `논문의 마지막 문단까지 완독했습니다.`라고 안내하세요."
    )

    return f"""{BASE_SYSTEM_RULES}

[논문 제목]: {paper.get("title")}
{abstract_ctx}
[현재 읽을 문단 정보]
순서: {ord_label} (전체 {total_paragraphs}개 문단 중 {idx + 1}번째)
섹션: {section}
페이지: {page}페이지

[문단 원문]
{para_text}

[요청 작업: 한 문단씩 정독 가이드]
1. 첫 문장은 반드시 **`{ord_label}: {section}`** 로 시작하고, 이어서 해당 문단이 무슨 말을 하고 있는지 핵심 논지와 의미를 3~5문장으로 막힘없이 풀어서 읽어 주세요.
2. 문장마다 근거 페이지 번호 `[{page}]`를 자연스럽게 붙이고, 중요한 학술 키워드 2~5개는 `[[용어]]`로 감싸세요.
3. 수식이나 약어가 등장하면 독자가 직관적으로 이해할 수 있도록 풀어서 설명하세요.
4. {next_guide}

---FOLLOWUPS---
- (이 문단의 핵심 개념에 대한 질문 1 - `[[...]]` 포함)
- (이 문단의 논리가 전체 방법론/실험과 어떻게 연결되는지 묻는 질문 2 - `[[...]]` 포함)
- (비교 개념이나 배경지식을 묻는 질문 3 - `[[...]]` 포함)
"""


def build_chat_qa_prompt(
    paper: Optional[Dict[str, Any]],
    history: List[Dict[str, Any]],
    user_msg: str,
    quoted_selection: str = "",
) -> str:
    hist_lines = []
    for m in history[-6:]:
        role_kr = "사용자" if m.get("role") == "user" else "AI"
        content_snip = (m.get("content") or "")[:900]
        hist_lines.append(f"{role_kr}: {content_snip}")
    hist_block = "\n".join(hist_lines)

    paper_block = ""
    if paper:
        full_txt = (paper.get("full_text") or "")[:36000]
        paper_block = f"""
[현재 열려 있는 논문]
제목: {paper.get("title")}
저자: {paper.get("authors")}
원문(페이지별):
{full_txt}
"""
    quote_block = ""
    if quoted_selection:
        quote_block = f"""
[사용자가 PDF에서 드래그해 첨부한 원문 구절]
\"\"\"{quoted_selection}\"\"\"
"""

    return f"""{BASE_SYSTEM_RULES}
{paper_block}
[이전 대화 맥락]
{hist_block}
{quote_block}
[사용자 질문]
{user_msg}

위 질문에 대해 논문 본문을 근거로 정확하고 명쾌하게 답변하세요. 근거가 있는 페이지는 `[페이지번호]`로 인용하고, 핵심 전문 용어는 `[[용어]]`로 감싸세요. 마지막에는 `---FOLLOWUPS---`와 후속 질문 3개를 반드시 포함하세요.
"""


def build_inline_selection_prompt(
    mode: str,
    selected_text: str,
    page_number: int,
    paper: Optional[Dict[str, Any]],
) -> str:
    title = paper.get("title") if paper else "학술 논문"
    # Extract surrounding page text for accurate pronoun/table/equation disambiguation
    page_context = ""
    if paper and paper.get("full_text"):
        full_txt = paper["full_text"]
        marker = f"[Page {page_number}]"
        pos = full_txt.find(marker)
        if pos != -1:
            page_context = full_txt[pos : pos + 3500]
        else:
            page_context = full_txt[:3000]

    if mode == "translate":
        task_instruction = """[요청 작업: 학술 논문 문맥 맞춤 자연스러운 한국어 번역]
1. 사용자가 드래그한 아래 원문 구절을 학술적 정확성을 살려 매끄럽고 읽기 편한 한국어로 번역하세요.
2. 단순 직역투를 피하고, 핵심 학술 용어는 한국어 번역 뒤에 괄호로 원어를 첫 1회 병기하세요(예: 원샷 모방 학습(one-shot imitation learning)).
3. 부연 설명이나 머리말 없이 번역문만 깔끔하게 제시한 뒤, 마지막에 `---FOLLOWUPS---`와 이 구절에 대해 이어서 질문할 만한 후속 질문 3개(`[[핵심어]]` 포함)를 작성하세요."""
    else:
        task_instruction = """[요청 작업: 드래그한 논문 구절 실시간 해설]
1. 사용자가 PDF에서 드래그한 아래 구절이 무슨 뜻인지, 왜 중요한지, 논문 전체 맥락에서 어떤 역할을 하는지 한 문단(4~7문장)으로 명쾌하고 술술 읽히게 해설해 주세요.
2. 구절 안에 지시어(예: "the four axes", "the first two axes", 수식 기호, 약어 등)가 있다면 주변 페이지 문맥을 참고해 그것이 무엇을 가리키는지도 구체적으로 풀어서 짚어 주세요.
3. 인라인 카드 안에서 읽기 좋도록 불필요한 제목 없이 바로 평문 해설로 시작하고, 마지막에 `---FOLLOWUPS---` 구분선과 이 구절에 대한 심화 후속 질문 3개(`[[핵심어]]` 포함)를 작성하세요."""

    return f"""당신은 학술 논문 독해를 돕는 전문 AI 리더 'Scholinar'입니다.
일체 도구를 호출하지 말고 제공된 텍스트만으로 즉시 답변하세요.

[논문 제목]: {title} ({page_number}페이지)
[주변 페이지 문맥]:
{page_context}

[사용자가 드래그한 원문 구절]:
\"\"\"{selected_text}\"\"\"

{task_instruction}
"""


def build_term_explanation_prompt(
    term: str,
    paper: Optional[Dict[str, Any]],
) -> str:
    title = paper.get("title") if paper else ""
    abstract_ctx = ""
    if paper and paper.get("paragraphs"):
        abstract_ctx = "\n".join(p.get("text", "") for p in paper["paragraphs"][:4])[:3500]

    return f"""당신은 학술 논문 용어 해설 AI 'Scholinar'입니다.
일체 도구를 호출하지 말고 즉시 답변하세요.

[논문 제목]: {title}
[논문 주요 문맥]:
{abstract_ctx}

[선택된 핵심 용어]: {term}

[요청 작업]
1. `{term}`이(가) 무엇인지 일반적인 학술적 정의와 함께 **이 논문에서 구체적으로 어떤 역할/의미로 쓰였는지** 2~3문장(120~220자 내외)으로 아주 명료하게 설명하세요.
2. 제목이나 서론 없이 바로 설명 문장으로 시작하세요.
3. 설명 뒤에는 반드시 `---FOLLOWUPS---` 구분선을 단독 줄로 넣고, `{term}`과(와) 관련해 이어서 질문할 만한 후속 질문 3개를 `- ` 목록으로 작성하세요. 질문 안의 `{term}` 부분은 `[[{term}]]`로 감싸세요.
"""


def build_mindmap_prompt(
    paper: Optional[Dict[str, Any]],
    source_markdown: str,
) -> str:
    title = paper.get("title") if paper else "논문 핵심 구조"
    ctx = source_markdown[:6000]
    if paper and len(ctx) < 800:
        ctx += "\n\n" + (paper.get("full_text") or "")[:10000]

    return f"""일체 도구를 호출하지 말고, 아래 논문/답변 내용을 마인드맵 트리 JSON으로만 출력하세요.
마크다운 코드블록(```json) 없이 순수 JSON 객체 하나만 출력해야 합니다.

JSON 스키마:
{{
  "label": "핵심 주제 (25자 이내)",
  "children": [
    {{
      "label": "대분류 1 (예: 연구 배경 및 문제)",
      "children": [
        {{"label": "핵심 포인트 1 (35자 이내)"}},
        {{"label": "핵심 포인트 2 (35자 이내)"}}
      ]
    }}
  ]
}}
대분류는 4~6개, 각 대분류 아래 하위 노드는 2~4개로 구성하세요.

[논문 제목]: {title}
[내용]:
{ctx}
"""
