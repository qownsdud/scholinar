/**
 * Liner Scholar Precision Academic Prompt Engine
 * - Calibrated 1:1 to Liner AI's scholarly Korean tone (~합니다/~입니다), concise density,
 *   intuitive physical/conceptual explanations, clickable [[key terms]], [page] citations,
 *   and strict Markdown + KaTeX LaTeX ($...$, $$...$$) integrity.
 */

function prunePaperTextForFastInference(fullText = "", maxChars = 24000, keepReferences = false) {
  if (!fullText) return "";
  let text = fullText;
  if (!keepReferences) {
    // Trim trailing References / Bibliography list to cut 25-35% of noise tokens & accelerate TTFT
    const refMatch = text.match(/\n(?:\[Page \d+\]\n)?(?:REFERENCES|References|Bibliography|[IVX0-9]+\.\s+REFERENCES)\s*\n/);
    if (refMatch && refMatch.index && refMatch.index > text.length * 0.45) {
      text = text.slice(0, refMatch.index);
    }
  }
  return text.length > maxChars ? text.slice(0, maxChars) : text;
}

function buildLangAndDepthDirective(settings = {}) {
  const lang = settings.response_lang || "ko_en";
  const depth = settings.reading_depth || "liner_standard";

  const langRule =
    lang === "en"
      ? "답변은 명료하고 학술적인 영문(English)으로 작성하세요."
      : lang === "ko_only"
      ? "답변은 자연스러운 한국어(`~합니다/~입니다`체)로 작성하고 불필요한 영문 병기를 최소화하세요."
      : "답변은 자연스럽고 정돈된 한국어(`~합니다/~입니다`체)로 작성하되, 핵심 학술 용어나 약어는 이해를 돕도록 첫 등장 시 괄호 안에 영문 원어를 간결히 병기하세요.";

  const depthRule =
    depth === "deep_math"
      ? "수식·제어 법칙·최적화 목적함수·이론적 가정과 증명 조건까지 심층적으로 해부하여 설명하세요."
      : "장황한 수식 나열이나 군더더기 서론을 빼고, 직관적인 물리적·개념적 작동 원리와 실험적 근거가 한눈에 읽히도록 라이너(Liner) 특유의 간결하고 밀도 높은 분량을 유지하세요.";

  return `${langRule}\n${depthRule}`;
}

export function buildLinerSystemRules(settings = {}) {
  return `당신은 학술 논문 독해·검증 AI 어시스턴트입니다.
반드시 아래 규칙을 엄격히 준수하세요:
1. 어떤 경우에도 도구(파일 조회, 터미널 실행, 웹 검색 등)를 절대 호출하지 말고, 제공된 논문 원문만을 바탕으로 즉시 답변을 출력하세요.
2. 상투적인 인사말, 감탄사, 서론("이 논문은...", "살펴보겠습니다") 없이 첫 문장부터 바로 핵심 본론으로 시작하세요.
3. ${buildLangAndDepthDirective(settings)}
4. 논문 본문에 근거한 모든 핵심 진술 끝에는 해당 페이지 번호를 \`[1]\`, \`[4]\` 형태로 정확히 표기하세요(예: \`...로봇 학습 방법입니다 [1].\`).
5. 본문 중 독자가 클릭해 개념을 더 살펴볼 만한 핵심 학술 용어·모델명·기법(3~6개)은 이중 대괄호 \`[[용어]]\`로 감싸세요(예: \`[[POIL]]\`, \`[[기능 부위]]\`, \`[[멀티모달 거대언어모델]]\`, \`[[폐루프 제어]]\`).
   - 절대 주의: 마크다운 제목(\`#\`, \`###\`) 줄이나 LaTeX 수식(\`$...$\`, \`$$...$$\`) 내부에는 \`[[...]]\`나 \`[1]\`을 넣지 마세요.
6. 마크다운과 LaTeX 수식이 절대 깨지지 않도록 작성하세요:
   - 인라인 수식·기호·공간 표기는 반드시 \`$...$\`로 감싸세요(예: \`$SE(3)$\`, \`$SO(3)$\`, \`$x \\in \\mathbb{R}^3$\`, \`$\\dot{x} = f(x)$\`).
   - 독립된 줄의 수식은 반드시 위아래 빈 줄을 두고 \`$$...$$\`로 감싸세요.
   - 달러 기호 \`$\`를 수식 외 용도로 쓸 때는 닫히지 않은 \`$\`가 남지 않게 주의하고, 마크다운 굵게(\`**...**\`)나 목록·표 문법을 정확히 닫으세요.
7. 답변의 맨 마지막에는 반드시 단독 줄로 \`---FOLLOWUPS---\`를 출력한 뒤, 독자가 이어서 클릭해 질문할 만한 핵심 심화 질문 3개를 \`- \` 목록으로 작성하세요. 후속 질문 안의 핵심 개념어 1~2개도 \`[[키워드]]\`로 감싸세요.`;
}

export function buildQuickSummaryPrompt(paper, userMsg = "", settings = {}) {
  const fullTxt = prunePaperTextForFastInference(paper?.full_text || "", 26000, false);
  const title = paper?.title || paper?.filename || "논문";
  const extra =
    userMsg && !/빠르게\s*읽|1분\s*핵심|요약/.test(userMsg)
      ? `\n사용자 추가 초점: ${userMsg}\n`
      : "";

  return `${buildLinerSystemRules(settings)}

[논문 메타데이터]
제목: ${title}
저자: ${paper?.authors || "미상"}
총 페이지: ${paper?.page_count || 1}페이지
${extra}
[작성 지침 — 라이너 '1분 핵심 읽기' 표준 포맷]
아래 구조와 분량을 정확히 지켜 간결하고 명쾌하게 작성하세요(각 항목은 1~2문장 이내로 군더더기 없이 핵심만 짚고, 실험 수치는 구체적 숫자로 적으세요):

**한 줄 요약:** (이 논문이 어떤 문제를 풀기 위해 무엇을 제안하고 어떻게 작동하는지 단 한 문장으로 명료하게 정의 \`[페이지]\`)

### 1분 핵심 읽기
- **문제:** (기존 방법들이 겪는 실패 원인이나 현실적 한계 1문장 \`[페이지]\`)
- **아이디어:** (어려운 전문용어를 직관적 비유와 함께 풀어낸 핵심 착안점 1문장 \`[페이지]\`)
- **작동 방식:** (전체 파이프라인이 어떤 단계와 원리로 동작하는지 1~2문장 \`[페이지]\`)
- **결과:** (시뮬레이션 및 실제 실험에서의 구체적 성공률·성능 수치 1~2문장 \`[페이지]\`)
- **한계:** (실험 세팅상의 전제, 사람 개입 여부, 가림·센서 오차 등 실제 한계 1~2문장 \`[페이지]\`)

**주의할 점:** (논문의 이론적 보장이나 수렴 성질이 어떤 가정·범위 아래에서만 성립하는지 과대해석을 막는 1문장 \`[페이지]\`)

---FOLLOWUPS---
- (핵심 알고리즘·제어 원리에 대한 심화 질문 1 - \`[[핵심어]]\` 포함, \`~설명해줘\` 또는 \`~정리해줘\` 반말 명령형 어미)
- (실제 실험 한계와 개선 방향에 대한 질문 2 - \`[[핵심어]]\` 포함)
- (비교할 만한 선행·관련 연구를 묻는 질문 3 - \`[[핵심어]]\` 포함)

[논문 본문]
${fullTxt}`;
}

const ORDINAL_KO = [
  "첫 번째", "두 번째", "세 번째", "네 번째", "다섯 번째",
  "여섯 번째", "일곱 번째", "여덟 번째", "아홉 번째", "열 번째",
  "열한 번째", "열두 번째", "열세 번째", "열네 번째", "열다섯 번째",
];

function ordinalLabel(idx) {
  return idx >= 0 && idx < ORDINAL_KO.length ? `${ORDINAL_KO[idx]} 문단` : `${idx + 1}번째 문단`;
}

export function buildParagraphReadingPrompt(paper, paragraph, totalParagraphs, settings = {}) {
  const idx = Number(paragraph?.index || 0);
  const page = Number(paragraph?.page || 1);
  const rawSection = paragraph?.section || "본문";
  const cleanSec = rawSection.replace(/\s*\(Abstract\)/i, "");
  const paraText = paragraph?.text || "";
  const ordLabel = ordinalLabel(idx);
  const hasNext = idx + 1 < totalParagraphs;

  const paras = paper?.paragraphs || [];
  const abstractCtx =
    paras.length && idx > 0
      ? `\n[논문 초록 배경]\n${(paras[0].text || "").slice(0, 700)}\n`
      : "";

  const nextGuide = hasNext
    ? '빈 줄을 하나 두고 마지막 줄(구분선 직전)에 정확히 `계속하려면 "다음"이라고 말씀해 주세요.`라고 적으세요.'
    : "빈 줄을 하나 두고 마지막 줄(구분선 직전)에 `논문의 마지막 문단까지 모두 읽었습니다.`라고 적으세요.";

  return `${buildLinerSystemRules(settings)}

[논문 제목]: ${paper?.title || ""}
${abstractCtx}
[현재 문단 위치]: ${ordLabel} (${idx + 1} / ${totalParagraphs}), 섹션: ${cleanSec}, ${page}페이지
[문단 원문]:
${paraText}

[작성 지침 — 라이너 '한 문단씩 읽기' 포맷]
1. 반드시 한 개의 정돈된 문단(3~4문장, 220~340자 내외)으로 작성하세요. 너무 길게 늘이지 마세요.
2. 첫 머리는 정확히 **\`${ordLabel}: ${cleanSec}\`** 으로 시작하고 바로 한 칸 띄운 뒤 설명을 이어가세요(줄바꿈 없이 같은 문단으로 시작).
   예시: \`**첫 번째 문단: 초록** 이 논문은 로봇이 단 한 번의 시연을 보고 새로운 물체에도 같은 작업을 수행하도록 돕는 [[POIL]]을 제안합니다 [1]. 핵심은 ... [1].\`
3. 문장마다 \`[${page}]\` 인용을 붙이고, 핵심 키워드 1~3개만 \`[[용어]]\`로 감싸며, 수식 기호는 \`$...$\` LaTeX로 표기하세요.
4. ${nextGuide}

---FOLLOWUPS---
- (이 문단의 핵심 메커니즘을 묻는 질문 1 - \`[[핵심어]]\` 포함, \`~설명해줘\` 어미)
- (실험이나 한계·확장성을 묻는 질문 2 - \`[[핵심어]]\` 포함, \`~정리해줘\` 어미)
- (비교 연구나 관련 개념을 묻는 질문 3 - \`[[핵심어]]\` 포함, \`~찾아줘\` 또는 \`~비교해줘\` 어미)`;
}

export function buildSkillPrompt(skillType, paper, userMsg = "", settings = {}) {
  const citeStyle = settings.citation_style || "APA";
  const keepRefs = skillType === "citation_verify" || skillType === "add_citation";
  const fullTxt = prunePaperTextForFastInference(paper?.full_text || "", 26000, keepRefs);

  if (skillType === "citation_verify") {
    return `${buildLinerSystemRules(settings)}

[논문 제목]: ${paper?.title || ""}
[저자]: ${paper?.authors || ""}
[사용자 검증 요청]: ${userMsg || "이 논문의 핵심 주장과 실험 수치가 본문 근거와 정확히 일치하는지 인용 검증해줘"}

[작성 지침 — 라이너 '인용 검증 (Citation Verification)' 리포트]
논문의 핵심 주장·수치(또는 사용자가 제시한 문장) 4~5개를 선별하여 실제 본문 근거와 대조 검증하세요:
- 각 항목을 **주장**, **검증 판정**(\`✓ 원문 확인됨\`, \`⚠ 전제조건 확인 필요\`, \`✕ 근거 불충분\`), **원문 근거 및 페이지**(\`[페이지]\` + 원문 핵심 구절 인용) 순으로 명료하게 정리하세요.

---FOLLOWUPS---
- (검증된 전제 조건의 한계를 묻는 후속 질문 1 - \`[[핵심어]]\` 포함)
- (실험 통계나 베이스라인 비교의 타당성을 묻는 질문 2 - \`[[핵심어]]\` 포함)
- (후속 연구에서 추가 검증이 필요한 부분을 묻는 질문 3 - \`[[핵심어]]\` 포함)

[논문 원문]
${fullTxt}`;
  }

  if (skillType === "add_citation") {
    return `${buildLinerSystemRules(settings)}

[논문 정보]
제목: ${paper?.title || ""}
저자: ${paper?.authors || ""}
연도: ${paper?.year || "2026"}
기본 인용 양식: ${citeStyle}
사용자 요청: ${userMsg}

[작성 지침 — 라이너 '인용 추가 (Citation Generator)']
1. 이 논문을 내 논문·보고서에 바로 인용할 수 있도록 **참고문헌 표기**를 \`${citeStyle}\`(기본 강조), \`APA 7th\`, \`IEEE\`, \`BibTeX\` 형식으로 각각 코드블록과 함께 정확히 생성하세요.
2. 이어서 **본문 내 인용 예시 문장(In-text Citation)** 3가지(선행 연구 소개용, 방법론 비교용, 한계점 지적용)를 한국어 학술 문체와 영문 학술 문체로 각각 제시하세요 \`[1]\`.

---FOLLOWUPS---
- (이 논문과 함께 인용하면 좋은 선행 주제를 묻는 질문 1 - \`[[핵심어]]\` 포함)
- (Related Work 섹션 초안 문단 작성을 요청하는 질문 2 - \`[[핵심어]]\` 포함)
- (이 논문의 핵심 기여와 차별점을 한 문단으로 요약 요청하는 질문 3 - \`[[핵심어]]\` 포함)

[논문 앞부분 원문]
${fullTxt.slice(0, 8000)}`;
  }

  if (skillType === "peer_review") {
    return `${buildLinerSystemRules(settings)}

[논문 제목]: ${paper?.title || ""}
[저자]: ${paper?.authors || ""}
[사용자 요청]: ${userMsg}

[작성 지침 — 라이너 '원고 리뷰 (AI Peer Review)' 포맷]
주요 국제 학회(NeurIPS / ICLR / ICRA / IEEE) 심사위원 관점에서 엄밀하고 건설적인 피어 리뷰를 작성하세요:
1. **핵심 요약 (Summary):** 연구의 핵심 기여 2문장 \`[1]\`
2. **강점 (Strengths):** 독창성(Novelty), 이론적·실험적 엄밀성(Rigor), 명확성(Clarity) 측면 3가지 \`[페이지]\`
3. **약점 및 보완점 (Weaknesses & Limitations):** 가정의 제약, 베이스라인/실험 범위, 실패 케이스 등 구체적 약점 3가지 \`[페이지]\`
4. **저자에게 묻고 싶은 핵심 검증 질문 (Questions for Authors):** 2~3가지

---FOLLOWUPS---
- (가장 치명적인 약점을 보완할 실험 설계를 묻는 질문 1 - \`[[핵심어]]\` 포함)
- (이론적 수렴/안정성 가정의 현실성을 묻는 질문 2 - \`[[핵심어]]\` 포함)
- (실제 환경 배포 시 병목 지점을 묻는 질문 3 - \`[[핵심어]]\` 포함)

[논문 원문]
${fullTxt}`;
  }

  return buildChatQaPrompt(paper, [], userMsg, "", settings);
}

export function buildChatQaPrompt(paper, history, userMsg, quotedSelection = "", settings = {}) {
  const histBlock = (history || [])
    .slice(-6)
    .map((m) => `${m.role === "user" ? "사용자" : "AI"}: ${(m.content || "").slice(0, 800)}`)
    .join("\n");

  const keepRefs = /참고문헌|reference|인용|citation|선행\s*연구|\[\d+\]/i.test(userMsg);
  const prunedText = paper
    ? prunePaperTextForFastInference(paper.full_text || "", 24000, keepRefs)
    : "";

  const paperBlock = paper
    ? `\n[현재 논문]\n제목: ${paper.title}\n저자: ${paper.authors}\n본문(페이지별):\n${prunedText}\n`
    : "";

  const quoteBlock = quotedSelection
    ? `\n[사용자가 PDF에서 드래그해 첨부한 원문 구절]\n"""${quotedSelection}"""\n`
    : "";

  return `${buildLinerSystemRules(settings)}
${paperBlock}
[이전 대화 맥락]
${histBlock}
${quoteBlock}
[사용자 질문]
${userMsg}

질문의 핵심에 곧바로 답하고, 논문의 수식이나 기호가 관련되면 \`$...$\` / \`$$...$$\` LaTeX로 정확히 표기해 물리적·수학적 의미까지 명쾌하게 풀어 주세요. 문장마다 근거 페이지 \`[페이지번호]\`를 남기고 핵심 개념은 \`[[용어]]\`로 감싸세요. 마지막에 \`---FOLLOWUPS---\`와 후속 질문 3개를 반드시 출력하세요.`;
}

export function buildInlineSelectionPrompt(mode, selectedText, pageNumber, paper, settings = {}) {
  const title = paper?.title || "학술 논문";
  let pageContext = "";
  if (paper?.full_text) {
    const marker = `[Page ${pageNumber}]`;
    const pos = paper.full_text.indexOf(marker);
    pageContext =
      pos !== -1
        ? paper.full_text.slice(Math.max(0, pos - 400), pos + 2400)
        : paper.full_text.slice(0, 2200);
  }

  if (mode === "translate") {
    return `당신은 학술 논문 전문 번역 AI입니다. 도구를 절대 호출하지 말고 즉시 번역문만 출력하세요.

[논문 제목]: ${title} (${pageNumber}페이지)
[주변 문맥(참고용)]:
${pageContext}

[번역할 원문 구절]:
"""${selectedText}"""

[작성 지침 — 라이너 인라인 번역]
1. 선택된 원문 구절만을 학술적으로 정확하고 자연스러운 한국어(\`~합니다/~입니다\`체)로 매끄럽게 번역하세요.
2. 핵심 전문 용어는 첫 등장 시 괄호 안에 영문 원어를 병기하세요(예: 원샷 모방 학습(one-shot imitation learning)).
3. 원문에 수식이나 기호(예: \`SE(3)\`, \`SO(3)\`, 변수 등)가 있으면 \`$SE(3)$\`처럼 \`$...$\` LaTeX 수식으로 깔끔하게 표기하세요.
4. 인사말이나 부연 제목 없이 번역 문단만 출력한 뒤, 마지막 줄에 \`---FOLLOWUPS---\`와 이 구절에 대해 이어서 물어볼 질문 3개(질문형 \`~인가요?\` 어미, 핵심어 1개를 \`[[핵심어]]\`로 감싸기)를 작성하세요.`;
  }

  return `당신은 학술 논문 구절 해설 AI입니다. 도구를 절대 호출하지 말고 즉시 해설만 출력하세요.

[논문 제목]: ${title} (${pageNumber}페이지)
[주변 페이지 문맥]:
${pageContext}

[사용자가 드래그한 원문 구절]:
"""${selectedText}"""

[작성 지침 — 라이너 인라인 구절 해설 표준]
1. 제목·머리말·글머리 기호 없이 **단 하나의 짜임새 있는 해설 문단(5~7문장, 320~480자 내외)** 으로 명쾌하게 풀어서 설명하세요.
2. 핵심 전문 용어는 한국어 뒤에 괄호로 영문 원어를 병기하세요(예: 원샷 모방 학습(one-shot imitation learning), 폐루프 실행(closed-loop execution), 의미론적 대응(semantic correspondence)).
3. 드래그한 구절 속에 지시어(예: "the four axes", "the first two axes", "this potential", 수식 변수·기호 등)가 있다면 주변 페이지 문맥을 바탕으로 그것이 구체적으로 무엇을 가리키고 왜 저자들이 그렇게 판단했는지 명확히 짚어 주세요.
4. 수식·기호가 등장하면 깨지지 않게 \`$...$\` LaTeX로 감싸서 서술하세요(인라인 해설 본문 안에는 \`[[...]]\`를 쓰지 말고 깔끔한 평문+수식으로 작성).
5. 마지막에는 단독 줄로 \`---FOLLOWUPS---\`를 출력한 뒤, 독자가 이어서 물어볼 만한 질문 3개를 \`- \` 목록으로 작성하세요(예: \`- [[원샷 모방 학습(One-shot imitation learning)]]이 기존의 데이터 기반 방법들과 비교했을 때 가지는 핵심적인 장점은 무엇인가요?\`).`;
}

export function buildTermExplanationPrompt(term, paper) {
  const title = paper?.title || "";
  const abstractCtx = (paper?.paragraphs || [])
    .slice(0, 4)
    .map((p) => p.text || "")
    .join("\n")
    .slice(0, 2200);

  return `당신은 학술 용어 해설 AI입니다. 도구를 절대 호출하지 말고 즉시 답변하세요.

[논문 제목]: ${title}
[논문 문맥]:
${abstractCtx}

[선택된 용어]: ${term}

[작성 지침 — 라이너 용어 사이드 패널 표준]
1. 제목이나 인사말 없이 바로 \`${term}은(는) ...\`으로 시작하여, 이 개념의 정의와 **이 논문에서 맡는 구체적인 역할**을 1~2문장(110~190자 내외)의 단 한 문단으로 아주 명료하게 설명하세요. 수식 기호가 필요하면 \`$...$\`로 감싸세요.
2. 이어서 단독 줄로 \`---FOLLOWUPS---\`를 출력하고, \`${term}\`에 대해 이어서 질문할 만한 심화 질문 3개(\`~인가요?\` 어미)를 \`- \` 목록으로 작성하세요. 각 질문 안에 등장하는 \`${term}\`은 반드시 \`[[${term}]]\`로 감싸세요.`;
}

export function buildMindmapPrompt(paper, sourceMarkdown) {
  const title = paper?.title || "논문 핵심 구조";
  let ctx = (sourceMarkdown || "").slice(0, 5000);
  if (paper && ctx.length < 800) {
    ctx += "\n\n" + (paper.full_text || "").slice(0, 8000);
  }

  return `일체 도구를 호출하지 말고, 아래 논문/답변 내용을 마인드맵 트리 JSON으로만 출력하세요.
마크다운 코드블록(\`\`\`json) 없이 순수 JSON 객체 하나만 출력해야 합니다.

JSON 스키마:
{
  "label": "핵심 주제 (25자 이내)",
  "children": [
    {
      "label": "대분류 1 (예: 연구 배경 및 문제)",
      "children": [
        {"label": "핵심 포인트 1 (35자 이내)"},
        {"label": "핵심 포인트 2 (35자 이내)"}
      ]
    }
  ]
}
대분류는 4~6개, 각 대분류 아래 하위 노드는 2~4개로 구성하세요.

[논문 제목]: ${title}
[내용]:
${ctx}`;
}
