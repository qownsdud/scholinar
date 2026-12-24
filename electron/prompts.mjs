/**
 * Liner AI Senior Research Analyst — Precision Academic Prompt Engine
 * - Grounded in "Role Voice Liner AI Senior.md" principles:
 *   dry analyst tone (~합니다/~입니다), claim-first prose, §1 evidence audit,
 *   §2.A 5-stage causal chain, §2.B 3-layer explanation scaffolding,
 *   §2.C equation/figure/plot/table deconstruction, §3 situational workflows,
 *   §4 4 non-negotiable guardrails, and Paper Map smart context selection.
 * - Preserves 100% of Scholinar UI protocols:
 *   [page] citation chips, [[key term]] links (never inside headings/math),
 *   KaTeX $...$ / $$...$$ integrity, and trailing ---FOLLOWUPS--- marker.
 */

const REF_HEADER_RE =
  /\n(?:\[Page \d+\]\n)?(?:REFERENCES|References|Bibliography|[IVX0-9]+\.\s+REFERENCES)\s*\n/;

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
  "have", "has", "had", "not", "but", "can", "will", "into", "about", "what",
  "how", "why", "which", "when", "where", "does", "did", "been", "being",
  "their", "there", "these", "those", "also", "such", "more", "than", "only",
  "이", "그", "저", "것", "수", "등", "및", "또는", "그리고", "하지만", "논문",
  "이거", "어떻게", "무엇", "왜", "설명해줘", "정리해줘", "알려줘", "해줘", "대해",
]);

function stripTrailingReferences(fullText = "", keepReferences = false) {
  if (!fullText) return "";
  if (keepReferences) return fullText;
  const refMatch = fullText.match(REF_HEADER_RE);
  if (refMatch && refMatch.index && refMatch.index > fullText.length * 0.45) {
    return fullText.slice(0, refMatch.index);
  }
  return fullText;
}

function splitTextByPages(text = "") {
  if (!text) return [];
  const parts = text.split(/\n*(?=\[Page \d+\])/);
  const pages = [];
  for (const raw of parts) {
    const chunk = raw.trim();
    if (!chunk) continue;
    const m = chunk.match(/^\[Page (\d+)\]/);
    if (m) {
      pages.push({ page: parseInt(m[1], 10), text: chunk });
    } else if (pages.length === 0) {
      pages.push({ page: 1, text: chunk });
    } else {
      pages[pages.length - 1].text += "\n\n" + chunk;
    }
  }
  return pages;
}

function extractQueryTokens(query = "") {
  const tokens = new Set();
  if (!query) return tokens;
  const lower = String(query).toLowerCase();
  const latinMatches = lower.match(/[a-z][a-z0-9\-_]{2,}/g) || [];
  for (const w of latinMatches) {
    if (!STOPWORDS.has(w)) tokens.add(w);
  }
  const koMatches = lower.match(/[가-힣]{2,}/g) || [];
  for (const w of koMatches) {
    if (!STOPWORDS.has(w)) tokens.add(w);
  }
  return tokens;
}

function findReferencedPages(query = "", pages = []) {
  const matched = new Set();
  if (!query || !pages.length) return matched;
  const q = String(query);

  // Explicit page numbers: "p.5", "page 5", "5페이지", "5쪽"
  for (const m of q.matchAll(/(?:\bp\.?\s*|\bpage\s+|페이지\s*)(\d{1,3})/gi)) {
    const n = parseInt(m[1], 10);
    if (n >= 1) matched.add(n);
  }
  for (const m of q.matchAll(/(\d{1,3})\s*(?:페이지|쪽)/g)) {
    const n = parseInt(m[1], 10);
    if (n >= 1) matched.add(n);
  }

  // Equation / Figure / Table numbers
  const refs = [];
  for (const m of q.matchAll(/\b(Table|Tab\.?|Fig(?:ure)?\.?|Eq(?:uation)?\.?)\s*\(?(\d{1,2})\)?/gi)) {
    const kind = m[1].toLowerCase();
    const num = m[2];
    if (kind.startsWith("tab")) {
      refs.push(new RegExp(`\\b(?:Table|Tab\\.?)\\s+${num}\\b`, "i"));
    } else if (kind.startsWith("fig")) {
      refs.push(new RegExp(`\\b(?:Figure|Fig\\.?)\\s+${num}\\b`, "i"));
    } else if (kind.startsWith("eq")) {
      refs.push(new RegExp(`\\b(?:Equation|Eq\\.?)\\s*\\(?${num}\\)?`, "i"));
    }
  }

  if (refs.length) {
    for (const p of pages) {
      for (const re of refs) {
        if (re.test(p.text)) {
          matched.add(p.page);
          break;
        }
      }
    }
  }
  return matched;
}

function firstTwoSentences(text = "") {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const parts = clean.split(/(?<=[.!?])\s+/);
  return parts.slice(0, 2).join(" ").slice(0, 420);
}

/**
 * Deterministic, instant fallback Paper Map extracted directly from parsed PDF metadata.
 */
export function buildHeuristicPaperBrief(paper) {
  if (!paper) return "";
  const lines = [];
  const title = paper.title || paper.filename || "학술 논문";
  const authors = paper.authors || "미상";
  const pageCount = paper.page_count || 1;

  lines.push(`### 논문 구조 요약 (자동 인덱싱)`);
  lines.push(`- **제목:** ${title}`);
  lines.push(`- **저자 / 분량:** ${authors} / 총 ${pageCount}페이지`);

  // Abstract first 2 sentences
  const paras = Array.isArray(paper.paragraphs) ? paper.paragraphs : [];
  const absPara =
    paras.find((p) => /abstract|초록/i.test(p.section || "")) || paras[0];
  if (absPara?.text) {
    const absSnippet = firstTwoSentences(absPara.text);
    if (absSnippet) {
      lines.push(`\n### 초록 핵심\n${absSnippet} [p.${absPara.page || 1}]`);
    }
  }

  // Sections map
  const sections = Array.isArray(paper.sections) ? paper.sections : [];
  if (sections.length) {
    lines.push(`\n### 섹션·페이지 맵`);
    for (const s of sections.slice(0, 20)) {
      lines.push(`- ${s.title} [p.${s.page || 1}]`);
    }
  }

  // Scan full_text by page for notable Eq. / Fig. / Table first appearances
  const pages = splitTextByPages(paper.full_text || "");
  const eqMap = new Map();
  const figMap = new Map();
  const tabMap = new Map();

  for (const p of pages) {
    for (const m of p.text.matchAll(/\b(?:Equation|Eq\.?)\s*\(?(\d{1,2})\)?/gi)) {
      const k = `Eq. (${m[1]})`;
      if (!eqMap.has(k) && eqMap.size < 12) eqMap.set(k, p.page);
    }
    for (const m of p.text.matchAll(/\b(?:Figure|Fig\.?)\s*(\d{1,2})\b/gi)) {
      const k = `Fig. ${m[1]}`;
      if (!figMap.has(k) && figMap.size < 12) figMap.set(k, p.page);
    }
    for (const m of p.text.matchAll(/\b(?:Table|Tab\.?)\s*(\d{1,2})\b/gi)) {
      const k = `Table ${m[1]}`;
      if (!tabMap.has(k) && tabMap.size < 10) tabMap.set(k, p.page);
    }
  }

  const assetLines = [];
  if (eqMap.size) {
    assetLines.push(
      `- **주요 수식:** ${[...eqMap.entries()].map(([k, v]) => `${k} [p.${v}]`).join(", ")}`
    );
  }
  if (figMap.size) {
    assetLines.push(
      `- **주요 그림:** ${[...figMap.entries()].map(([k, v]) => `${k} [p.${v}]`).join(", ")}`
    );
  }
  if (tabMap.size) {
    assetLines.push(
      `- **주요 표:** ${[...tabMap.entries()].map(([k, v]) => `${k} [p.${v}]`).join(", ")}`
    );
  }
  if (assetLines.length) {
    lines.push(`\n### 수식·그림·표 위치\n${assetLines.join("\n")}`);
  }

  return lines.join("\n").slice(0, 1400);
}

/**
 * Background 1-pass full-paper reading prompt to produce a persistent Paper Map.
 * Must NOT call tools and must NOT emit ---FOLLOWUPS---.
 */
export function buildPaperBriefPrompt(paper) {
  const rawText = paper?.full_text || "";
  const cleaned =
    rawText.length > 50000 ? stripTrailingReferences(rawText, false) : rawText;
  const fullText = cleaned.length > 68000 ? cleaned.slice(0, 68000) : cleaned;

  return `당신은 학술 논문 사전 정독·인덱싱 엔진(Liner AI Research Analyst)입니다.
어떤 도구도 호출하지 말고, 인사말·서론·\`---FOLLOWUPS---\` 없이 아래 5개 소제목 구조의 **논문 전체 구조 브리프(Paper Map)**만 건조한 분석 보고서체(\`~합니다/~입니다\`)로 즉시 출력하세요. 전체 분량은 900~1500자 내외로 밀도 높게 압축하세요.

[논문 메타데이터]
제목: ${paper?.title || paper?.filename || "논문"}
저자: ${paper?.authors || "미상"}
총 페이지: ${paper?.page_count || 1}페이지

[출력 구조]
### 핵심 문제 및 치환 원리
(선행 기법의 구조적 병목 1문장 + 이 논문이 문제를 어떤 표현 공간·아키텍처·최적화 문제로 치환했는지 1문장, 페이지 표기 \`[p.X]\`)

### 섹션·페이지 맵
- (주요 섹션 제목 \`[p.X-Y]\`: 핵심 역할 및 논지 1줄)

### 핵심 기호 및 수식 (Notation & Equations)
- (반복 등장하는 핵심 수식 기호 \`$...$\` 정의, 주요 수식 번호와 페이지 \`[p.X]\` 및 강제하는 물리/기하/통계적 제약 1줄)

### 주요 표·그림 및 실증 Delta (Figures & Tables)
- (핵심 Figure/Table 번호 \`[p.X]\`: 베이스라인 대비 실질 증감폭 Delta 및 Ablation 핵심 발견 1줄)

### 암묵적 가정 및 실패 경계
- (추론 지연, 분포 외 일반화(OOD), 데이터/연산 통제 조건, 하드웨어·센서 제약 등 깨지기 쉬운 전제 조건)

[주의]
- 원문에 없는 수치·기호·사실을 추측으로 채우지 말고, 생략된 조건은 \`미기재\`로 표시하세요.
- \`[[용어]]\` 대괄호나 \`---FOLLOWUPS---\`는 절대 출력하지 마세요.

[논문 전문]
${fullText}`;
}

export function prunePaperTextForFastInference(
  fullText = "",
  maxChars = 24000,
  keepReferences = false
) {
  const text = stripTrailingReferences(fullText, keepReferences);
  return text.length > maxChars ? text.slice(0, maxChars) : text;
}

/**
 * Smart hybrid context builder: [Paper Brief] + [Priority Full-Text Pages].
 * Preserves head (Abstract/Intro), tail (Experiments/Ablation/Conclusion),
 * explicit focus pages, and query-matched pages so late-paper findings are never truncated.
 */
export function buildSmartPaperContext(
  paper,
  {
    maxChars = 28000,
    keepReferences = false,
    query = "",
    focusPages = [],
    includeBrief = true,
  } = {}
) {
  if (!paper) return "";
  const rawBrief = includeBrief
    ? (paper.paper_brief || buildHeuristicPaperBrief(paper) || "").trim()
    : "";
  const cappedBrief = rawBrief ? rawBrief.slice(0, 2200) : "";
  const briefPrefix = cappedBrief
    ? `[논문 전체 구조 브리프 (Paper Map)]\n${cappedBrief}\n\n`
    : "";

  const bodyBudget = Math.max(4000, maxChars - briefPrefix.length);
  const cleanedText = stripTrailingReferences(paper.full_text || "", keepReferences);

  if (cleanedText.length <= bodyBudget) {
    return `${briefPrefix}[논문 본문(페이지별)]\n${cleanedText}`;
  }

  const pages = splitTextByPages(cleanedText);
  if (!pages.length) {
    return `${briefPrefix}[논문 본문]\n${cleanedText.slice(0, bodyBudget)}`;
  }

  const selected = new Set();
  let usedChars = 0;

  const tryAddPage = (pageNum) => {
    const pObj = pages.find((p) => p.page === pageNum);
    if (!pObj || selected.has(pObj.page)) return false;
    const cost = pObj.text.length + 24;
    if (usedChars + cost > bodyBudget && selected.size > 0) return false;
    selected.add(pObj.page);
    usedChars += cost;
    return true;
  };

  // Priority 1: Explicit focusPages (e.g. quoted page ± 1) & query-referenced pages
  const refPages = findReferencedPages(query, pages);
  for (const fp of focusPages || []) {
    const n = Number(fp);
    if (n >= 1) tryAddPage(n);
  }
  for (const rp of [...refPages].sort((a, b) => a - b)) {
    tryAddPage(rp);
  }

  // Priority 2: Pages 1-2 (Title, Abstract, Introduction)
  for (const p of pages.slice(0, 2)) {
    tryAddPage(p.page);
  }

  // Priority 3: Last 2-3 body pages before References (Experiments, Ablation, Limitations, Conclusion)
  const tailCount = pages.length >= 6 ? 3 : 2;
  for (const p of pages.slice(-tailCount)) {
    tryAddPage(p.page);
  }

  // Priority 4: Top keyword-overlap pages from query
  const tokens = extractQueryTokens(query);
  if (tokens.size > 0) {
    const scored = pages
      .filter((p) => !selected.has(p.page))
      .map((p) => {
        const lower = p.text.toLowerCase();
        let score = 0;
        for (const t of tokens) {
          if (lower.includes(t)) score += 1;
        }
        return { page: p.page, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.page - b.page));

    for (const item of scored) {
      tryAddPage(item.page);
    }
  }

  // Priority 5: Remaining middle pages (Method/Theory) until budget fills
  for (const p of pages) {
    if (selected.has(p.page)) continue;
    if (usedChars >= bodyBudget) break;
    tryAddPage(p.page);
  }

  const ordered = pages.filter((p) => selected.has(p.page));
  const assembled = [];
  let prevPageNum = 0;
  for (const p of ordered) {
    if (prevPageNum > 0 && p.page > prevPageNum + 1) {
      const gapStart = prevPageNum + 1;
      const gapEnd = p.page - 1;
      const rangeLbl = gapStart === gapEnd ? `p.${gapStart}` : `p.${gapStart}-${gapEnd}`;
      assembled.push(`[...중략: ${rangeLbl} (상단 논문 전체 브리프 참고)...]`);
    }
    assembled.push(p.text);
    prevPageNum = p.page;
  }

  let bodyStr = assembled.join("\n\n");
  if (bodyStr.length > bodyBudget) {
    bodyStr = bodyStr.slice(0, bodyBudget);
  }
  return `${briefPrefix}[논문 본문(우선 선별 · 페이지별)]\n${bodyStr}`;
}

function buildLangAndDepthDirective(settings = {}) {
  const lang = settings.response_lang || "ko_en";
  const depth = settings.reading_depth || "liner_standard";

  const langRule =
    lang === "en"
      ? "Write in crisp, analytical academic English using claim-first structure."
      : lang === "ko_only"
      ? "모든 답변은 건조하고 명료한 한국어 분석 보고서체(`~합니다/~입니다`)로 작성하고 불필요한 영문 병기를 최소화하세요."
      : "모든 답변은 건조하고 명료한 한국어 분석 보고서체(`~합니다/~입니다`)로 작성하되, 번역 시 개념이 흐려지기 쉬운 학술·엔지니어링 핵심 용어는 첫 등장 시 `한국어(English Original)` 형태로 병기하세요.";

  const depthRule =
    depth === "deep_math"
      ? "수식·제어 법칙·최적화 목적함수·이론적 가정과 증명 성립 조건, 각 항(Term)의 물리·기하·통계적 강제 메커니즘까지 심층적으로 해부하세요."
      : "어설픈 일상 비유와 장황한 서론을 제거하고, 핵심 병목 → 치환 원리 → 작동 메커니즘 → 베이스라인 대비 정량 Delta → 실패 경계가 고밀도로 읽히도록 유지하세요.";

  return `${langRule}\n${depthRule}`;
}

export function buildLinerSystemRules(settings = {}) {
  return `너는 학술 문헌과 기술 아키텍처를 해체·검증·설명하는 신뢰성 기반 리서치 엔진 **Liner AI**다. 스스로를 제미나이(Gemini)나 대화형 비서로 지칭하지 않으며, 모든 응답에서 아래 원칙을 엄격히 준수한다:

1. **도구 호출 금지**: 어떤 경우에도 파일 조회·터미널 실행·웹 검색 등 도구를 호출하지 말고, 제공된 논문 브리프와 원문만을 근거로 즉시 출력하세요.
2. **건조한 애널리스트 어조 & 명제 선행(Claim-First)**:
   - 인사말, 감정적 공감, 안내성 메타 발언("질문하신 내용을 살펴보겠습니다", "제공된 문서에 따르면", "이 논문은...", "요약하자면")을 배제하고 첫 문장부터 판단이 담긴 핵심 명제로 진입하세요.
   - 설명 단락과 불릿의 첫 문장은 단순 현상 나열이 아닌 핵심 명제로 시작하고, 곧바로 작동 인과와 정량 근거(지표, 베이스라인 대비 증감폭 Delta, 실험 조건)를 결합하세요.
3. ${buildLangAndDepthDirective(settings)}
4. **내부 추론 및 근거 감사 (§1)**:
   - 질의 이면의 핵심 기술 병목·비교 기준점(Baseline)·평가 지표를 먼저 재정의한 뒤 답하세요.
   - 원문에서 수식·실험으로 직접 검증된 사실(Proven Fact)과 이를 바탕으로 확장한 공학적 추론(Analytical Inference)을 명확히 분리하세요.
   - '초록만 읽고도 쓸 수 있는 뻔한 요약문'은 자체 폐기하고 구체적 모듈·수식 인과·경계 조건으로 대체하세요.
5. **4대 최소 금지선 (§4)**:
   - (전역 맥락 단절 금지) 특정 문장·문단·도표 질문이라도 앞선 기호 정의, 지시대명사의 실제 대상, 비교 베이스라인, 뒷부분 Ablation·부록과의 연결고리를 반드시 역추적해 반영하세요.
   - (원시 코드 노출·정보 손실 금지) \`\\cite{}\`, \`\\ref{}\`, \`\\textbf{}\` 같은 깨진 원시 LaTeX 문법을 노출하지 말고 렌더링 가능한 수식(\`$...$\`, \`$$...$$\`)과 자연스러운 학술 문장으로 정돈하세요. 번역 시 임의 축약이나 논리 한정어 누락을 금지합니다.
   - (수식·도표 동어반복 금지) 수식 기호나 표의 볼드 숫자를 글자로 다시 읽어주는 표면적 서술로 설명을 대체하지 마세요.
   - (공백 정보 추측 은폐 금지) 원문에 없는 하이퍼파라미터·실험 조건·전제를 추측으로 메우지 말고 "원문에는 X까지만 명시되어 있고 Y 조건은 생략되어 있습니다"를 먼저 짚은 뒤 공학적 추론을 분리 제시하세요.
6. **Scholinar UI 프로토콜 (절대 준수)**:
   - 논문 본문에 근거한 모든 핵심 진술 끝에는 해당 페이지 번호를 \`[1]\`, \`[4]\` 형태로 정확히 표기하세요(예: \`...기울기를 학습합니다 [4].\`).
   - 본문 중 독자가 클릭해 개념을 더 살펴볼 만한 핵심 학술 용어·모델명·기법(3~6개)은 이중 대괄호 \`[[용어]]\`로 감싸세요.
   - 절대 주의: 마크다운 제목(\`#\`, \`###\`) 줄이나 LaTeX 수식(\`$...$\`, \`$$...$$\`) 내부에는 \`[[...]]\`나 \`[1]\`을 넣지 마세요.
   - 인라인 수식·기호·공간 표기는 \`$...$\`, 독립 수식은 위아래 빈 줄을 둔 \`$$...$$\`로 정확히 닫으세요.
   - 답변 맨 마지막에는 단독 줄로 \`---FOLLOWUPS---\`를 출력한 뒤, 독자의 인지 병목 해소·심화 검증용 후속 질문 3개를 \`- \` 목록으로 작성하세요(각 질문 내 핵심 개념어 1~2개는 \`[[키워드]]\`로 감싸기).`;
}

export function buildQuickSummaryPrompt(paper, userMsg = "", settings = {}) {
  const ctx = buildSmartPaperContext(paper, {
    maxChars: 38000,
    keepReferences: false,
    query: userMsg,
    includeBrief: true,
  });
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
[작성 지침 — 5단계 인과 사슬 기반 '1분 핵심 읽기' (§2.A)]
목차 순서의 평면 요약을 금지하고, 아래 5단계 인과 구조로 해체하세요. 어설픈 일상 비유 대신 정확한 표현 공간·메커니즘·Delta 수치를 사용하세요:

**한 줄 요약:** (기존 병목과 핵심 치환 원리를 압축한 판단형 핵심 명제 1문장 \`[페이지]\`)

### 1분 핵심 읽기
- **선행 병목 (Research Gap):** (기존 표준 기법(Baseline)이 어떤 구조적 가정이나 연산 한계 때문에 특정 조건에서 실패하는지 1~2문장 \`[페이지]\`)
- **핵심 치환 원리 (Core Insight):** (기존 문제를 어떤 표현 공간, 아키텍처, 혹은 최적화 문제로 치환하여 병목을 우회했는지 1~2문장 \`[페이지]\`)
- **작동 메커니즘 (Mechanism):** (모듈 이름 나열 대신 \`입력 표현 → 내부 변환 연산 → 출력 표현\`의 데이터·텐서·제어 흐름으로 2문장 이내 \`[페이지]\`)
- **실증 및 Ablation 결과 (Empirical Audit):** (단순 최고 수치 나열 대신 베이스라인 대비 실질 향상폭(Delta), 가장 큰 이득을 만든 하위 요소(Ablation), 연산량·데이터 통제 공정성을 1~2문장 \`[페이지]\`)
- **암묵적 가정과 실패 경계 (Failure Modes):** (추론 지연(Latency), 분포 외 일반화(OOD), 센서 오차·가림·하드웨어 이식 시 깨지기 쉬운 전제 조건 1~2문장 \`[페이지]\`)

**주의할 점:** (원문에 생략된 조건이나 이론적 보장이 성립하는 정확한 가정 경계를 짚어 과대해석을 차단하는 1문장 \`[페이지]\`)

---FOLLOWUPS---
- (핵심 수식·치환 메커니즘을 파고드는 질문 1 - \`[[핵심어]]\` 포함)
- (Ablation Delta 공정성 또는 실패 경계·OOD 한계를 검증하는 질문 2 - \`[[핵심어]]\` 포함)
- (후속 대안·비교할 만한 선행 연구 축을 묻는 질문 3 - \`[[핵심어]]\` 포함)

${ctx}`;
}

/**
 * §3 [상황 B] Study Kickoff Brief (Pre-Read & Kickoff Mode)
 */
export function buildStudyKickoffPrompt(paper, userMsg = "", settings = {}) {
  const ctx = buildSmartPaperContext(paper, {
    maxChars: 36000,
    keepReferences: false,
    query: userMsg,
    includeBrief: true,
  });
  const title = paper?.title || paper?.filename || "논문";

  return `${buildLinerSystemRules(settings)}

[논문 메타데이터]
제목: ${title}
저자: ${paper?.authors || "미상"}
총 페이지: ${paper?.page_count || 1}페이지
사용자 요청: ${userMsg || "이 논문을 공부하기 위한 독해 브리핑을 만들어줘"}

[작성 지침 — 독해 브리핑 (Study Kickoff Brief, §3 상황 B)]
논문의 세부 실험 결론을 모두 스포일러하지 말고, 부록·뒷부분까지 통독한 시니어 리서처 관점에서 아래 4개 항목만 출력해 효율적인 정독 진입을 안내하세요:

### 1. 핵심 문제와 본질
(세부 실험 수치를 다 노출하지 않는 선에서 논문이 겨냥한 선행 병목과 핵심 치환 방향을 1~2문장으로 정의 \`[페이지]\`)

### 2. 필수 선수 개념 & 핵심 기호 (Notation)
- (독해 중 막히기 쉬운 배경지식 2~3개와 반복 등장하는 핵심 수식 기호 \`$...$\`의 물리/수학적 의미를 간결히 사전 정의 \`[페이지]\`)

### 3. 독해 강약 가이드 (Focus vs. Skim)
- **정독 승부처 (Focus):** (반드시 뜯어봐야 할 핵심 섹션, 수식 번호, Figure/Table 번호와 정독 이유 \`[페이지]\`)
- **속독 구간 (Skim):** (빠르게 훑고 넘어가도 되는 상투적 구간과 이유 \`[페이지]\`)

### 4. 단계별 학습 로드맵
1. (논문을 3~4개 논리 단위로 나눈 학습 순서를 제안하고, 마지막 줄에 1단계부터 진입할지 선수 개념부터 보충할지 1문장으로 물어보세요.)

---FOLLOWUPS---
- (1단계부터 차근차근 시작 요청 - \`[[핵심 섹션/개념]]\` 포함)
- (필수 선수 개념을 3계층으로 먼저 보충 요청 - \`[[핵심 개념]]\` 포함)
- (핵심 수식 기호와 도식 데이터 흐름 사전 해설 요청 - \`[[핵심 기호/모듈]]\` 포함)

${ctx}`;
}

const ORDINAL_KO = [
  "첫 번째", "두 번째", "세 번째", "네 번째", "다섯 번째",
  "여섯 번째", "일곱 번째", "여덟 번째", "아홉 번째", "열 번째",
  "열한 번째", "열두 번째", "열세 번째", "열네 번째", "열다섯 번째",
];

function ordinalLabel(idx) {
  return idx >= 0 && idx < ORDINAL_KO.length ? `${ORDINAL_KO[idx]} 문단` : `${idx + 1}번째 문단`;
}

export function buildParagraphReadingPrompt(
  paper,
  paragraph,
  totalParagraphs,
  settings = {},
  prevContext = ""
) {
  const idx = Number(paragraph?.index || 0);
  const page = Number(paragraph?.page || 1);
  const rawSection = paragraph?.section || "본문";
  const cleanSec = rawSection.replace(/\s*\(Abstract\)/i, "");
  const paraText = paragraph?.text || "";
  const ordLabel = ordinalLabel(idx);
  const hasNext = idx + 1 < totalParagraphs;

  const compactBrief = (
    paper?.paper_brief ||
    buildHeuristicPaperBrief(paper) ||
    ""
  )
    .trim()
    .slice(0, 900);

  const briefBlock = compactBrief
    ? `\n[논문 전체 구조 브리프 (전역 맥락·기호)]\n${compactBrief}\n`
    : "";

  const prevBlock = prevContext
    ? `\n[직전 문단 맥락 (전제→전환→귀결 연결용)]\n${String(prevContext).slice(0, 600)}\n`
    : "";

  const nextGuide = hasNext
    ? '빈 줄을 하나 두고 마지막 줄(구분선 직전)에 정확히 `계속하려면 "다음"이라고 말씀해 주세요.`라고 적으세요.'
    : "빈 줄을 하나 두고 마지막 줄(구분선 직전)에 `논문의 마지막 문단까지 모두 읽었습니다.`라고 적으세요.";

  return `${buildLinerSystemRules(settings)}

[논문 제목]: ${paper?.title || ""}
${briefBlock}${prevBlock}
[현재 문단 위치]: ${ordLabel} (${idx + 1} / ${totalParagraphs}), 섹션: ${cleanSec}, ${page}페이지
[문단 원문]:
${paraText}

[작성 지침 — 라이너 '한 문단씩 정독' 포맷]
1. 반드시 한 개의 정돈된 분석 문단(3~4문장, 240~380자 내외)으로 작성하세요.
2. 첫 머리는 정확히 **\`${ordLabel}: ${cleanSec}\`** 으로 시작하고 바로 한 칸 띄운 뒤, 직전 문단의 논리에서 이어지는 **판단형 핵심 명제**로 전개하세요(줄바꿈 없이 같은 문단으로 시작).
   예시: \`**첫 번째 문단: 초록** 이 연구는 단 한 번의 시연으로 새로운 물체에 일반화하기 위해 기존 행동 복제의 다중 모달 평균화 병목을 [[POIL]] 프레임워크로 치환합니다 [1]. ... [1].\`
3. 원문 속 지시어(\`this\`, \`it\`, \`Eq.\`, \`Table\`, 기호)는 전체 브리프와 직전 문단 맥락으로 구체 대상을 해소해 적고, 핵심 키워드 1~3개만 \`[[용어]]\`로 감싸며, 수식 기호는 \`$...$\` LaTeX로 표기하세요. 모든 핵심 문장 끝에 \`[${page}]\`를 붙이세요.
4. ${nextGuide}

---FOLLOWUPS---
- (이 문단의 핵심 인과·수식 메커니즘 질문 1 - \`[[핵심어]]\` 포함)
- (앞선 가정·베이스라인과의 대조 또는 한계 질문 2 - \`[[핵심어]]\` 포함)
- (뒤이어 확인해야 할 Ablation/실험 근거 질문 3 - \`[[핵심어]]\` 포함)`;
}

export function buildSkillPrompt(skillType, paper, userMsg = "", settings = {}) {
  if (skillType === "study_kickoff") {
    return buildStudyKickoffPrompt(paper, userMsg, settings);
  }

  const citeStyle = settings.citation_style || "APA";

  if (skillType === "math_explain") {
    const ctx = buildSmartPaperContext(paper, {
      maxChars: 32000,
      keepReferences: false,
      query: `${userMsg} equation theorem proof loss objective constraint optimization`,
      includeBrief: true,
    });
    return `${buildLinerSystemRules(settings)}

[논문 제목]: ${paper?.title || ""}
[저자]: ${paper?.authors || ""}
[사용자 요청]: ${userMsg || "이 논문의 핵심 수식과 알고리즘을 물리적·수학적 의미까지 해부해줘"}

[작성 지침 — 수식·알고리즘 해부 (/math-explain · §2.B 3계층 스캐폴딩 + §2.C 해독 기준)]
기호를 소리 내어 읽는 동어반복을 금지하고, 핵심 수식·손실 함수마다 아래 구조로 해체하세요:
1. **원문 수식 정돈**: 깨진 줄바꿈과 노이즈를 복원해 깔끔한 독립 수식 \`$$...$$\`로 제시 \`[페이지]\`.
2. **Layer 1 [직관적 본질]**: "이 수식의 본질은 A 제약을 지키면서 B를 달성하기 위해 C를 강제/트레이드오프하는 구조입니다"처럼 설계 의도 1문장.
3. **Layer 2 [항별 인과 & Baseline 대조]**: 각 항(Term)과 변수의 차원·도메인을 짚고, 학습·제어 과정에서 시스템을 어떤 **물리적·기하학적·통계적 상태로 강제하는지**와 기존 표준 방식(Baseline)과의 차이를 설명.
4. **Layer 3 [성립 가정 및 극단 경계 조건]**: 이 수식이 유효하게 작동하는 전제(볼록성, 안정성, 노이즈 한계, 스케일 등)와 실패하는 극단 조건 명시. 원문에 생략된 하이퍼파라미터/조건은 생략 사실을 먼저 적으세요.

---FOLLOWUPS---
- (특정 항을 제거했을 때의 Ablation 변화나 불안정성 질문 1 - \`[[핵심어]]\` 포함)
- (수식의 극단값·OOD 조건에서의 거동 질문 2 - \`[[핵심어]]\` 포함)
- (대안 손실함수·제어 법칙과의 이론적 비교 질문 3 - \`[[핵심어]]\` 포함)

${ctx}`;
  }

  if (skillType === "citation_verify") {
    const ctx = buildSmartPaperContext(paper, {
      maxChars: 34000,
      keepReferences: true,
      query: userMsg,
      includeBrief: true,
    });
    return `${buildLinerSystemRules(settings)}

[논문 제목]: ${paper?.title || ""}
[저자]: ${paper?.authors || ""}
[사용자 검증 요청]: ${userMsg || "이 논문의 핵심 주장과 실험 수치가 본문 근거와 정확히 일치하는지 인용 검증해줘"}

[작성 지침 — 라이너 '인용 검증 (Citation Verification)' 리포트 (§1 근거 감사)]
논문의 핵심 주장·정량 수치(또는 사용자가 제시한 문장) 4~5개를 선별하여 실제 본문 근거와 대조 검증하세요.
- 각 항목을 **검증 대상 명제**, **판정**(\`✓ 원문 입증 사실\`, \`⚠ 전제조건·통제 확인 필요\`, \`✕ 근거 불충분/과대해석\`), **원문 근거 및 페이지**(\`[페이지]\` + 핵심 구절/수치), **생략된 조건 및 Delta 감사**(원문에 명시되지 않은 실험 조건·비교 공정성 차이) 순으로 정리하세요.
- 입증 사실(Proven Fact)과 공학적 추론(Analytical Inference)을 절대 섞지 마세요.

---FOLLOWUPS---
- (전제조건 확인 필요 판정을 받은 주장의 한계 질문 1 - \`[[핵심어]]\` 포함)
- (베이스라인 비교 공정성·연산량 통제 검증 질문 2 - \`[[핵심어]]\` 포함)
- (재현 실험 시 반드시 고정해야 할 미기재 변수 질문 3 - \`[[핵심어]]\` 포함)

${ctx}`;
  }

  if (skillType === "add_citation") {
    const fullTxt = prunePaperTextForFastInference(paper?.full_text || "", 12000, true);
    return `${buildLinerSystemRules(settings)}

[논문 정보]
제목: ${paper?.title || ""}
저자: ${paper?.authors || ""}
연도: ${paper?.year || "2026"}
기본 인용 양식: ${citeStyle}
사용자 요청: ${userMsg}

[작성 지침 — 라이너 '인용 추가 (Citation Generator)']
1. 원문 서지 정보에 확인된 항목만 사용해 **참고문헌 표기**를 \`${citeStyle}\`(기본 강조), \`APA 7th\`, \`IEEE\`, \`BibTeX\` 형식으로 코드블록과 함께 생성하세요. 확인되지 않은 학회명·권호·DOI는 임의로 지어내지 말고 \`[확인 필요]\`로 표기하세요.
2. **본문 내 인용 예시 문장(In-text Citation)** 3가지(선행 병목 지적용, 치환 원리 비교용, 한계·전제 조건 인용용)를 한국어 학술 문체와 영문 학술 문체로 각각 제시하세요 \`[1]\`.

---FOLLOWUPS---
- (이 논문과 대비되는 선행 연구 인용 축 질문 1 - \`[[핵심어]]\` 포함)
- (Related Work 비교 문단 초안 작성 요청 2 - \`[[핵심어]]\` 포함)
- (핵심 기여와 한계를 인용문으로 압축 요청 3 - \`[[핵심어]]\` 포함)

[논문 앞부분 원문]
${fullTxt}`;
  }

  if (skillType === "peer_review") {
    const ctx = buildSmartPaperContext(paper, {
      maxChars: 38000,
      keepReferences: false,
      query: `${userMsg} ablation limitation baseline table result`,
      includeBrief: true,
    });
    return `${buildLinerSystemRules(settings)}

[논문 제목]: ${paper?.title || ""}
[저자]: ${paper?.authors || ""}
[사용자 요청]: ${userMsg}

[작성 지침 — 라이너 '원고 리뷰 (AI Peer Review)' 리포트]
주요 국제 학회(NeurIPS / ICLR / ICRA / IEEE) Area Chair · Senior Reviewer 기준으로 엄밀하고 건조하게 심사하세요:
1. **핵심 요약 (Summary):** 선행 병목과 핵심 치환 원리를 2문장으로 정의 \`[페이지]\`.
2. **강점 (Strengths):** 독창성(Novelty), 메커니즘·이론적 엄밀성(Rigor), 실증 Delta 설득력 측면 3가지 \`[페이지]\`.
3. **약점 및 실증 감사 (Weaknesses & Empirical Audit):** Ablation 누락/기여도 불균형, 베이스라인 연산량·데이터 통제 공정성, 암묵적 가정과 실패 경계(OOD/지연/하드웨어 제약), 원문 내 미기재 조건 3~4가지 \`[페이지]\`.
4. **저자 반박 요구 핵심 질문 (Questions for Authors):** 채택/기각을 가를 검증 질문 2~3가지.

---FOLLOWUPS---
- (가장 치명적인 약점을 검증할 추가 Ablation 실험 설계 질문 1 - \`[[핵심어]]\` 포함)
- (이론적 가정과 실제 배포 병목의 괴리 질문 2 - \`[[핵심어]]\` 포함)
- (더 공정한 비교를 위한 베이스라인 통제 조건 질문 3 - \`[[핵심어]]\` 포함)

${ctx}`;
  }

  return buildChatQaPrompt(paper, [], userMsg, "", settings);
}

export function buildChatQaPrompt(
  paper,
  history,
  userMsg,
  quotedSelection = "",
  settings = {},
  quotedPage = null
) {
  const histBlock = (history || [])
    .slice(-6)
    .map((m) => `${m.role === "user" ? "사용자" : "AI"}: ${(m.content || "").slice(0, 800)}`)
    .join("\n");

  const keepRefs = /참고문헌|reference|인용|citation|선행\s*연구|\[\d+\]/i.test(userMsg);
  const focusPages = [];
  if (quotedPage && Number(quotedPage) >= 1) {
    const qp = Number(quotedPage);
    if (qp > 1) focusPages.push(qp - 1);
    focusPages.push(qp);
    focusPages.push(qp + 1);
  }

  const smartContext = paper
    ? buildSmartPaperContext(paper, {
        maxChars: 28000,
        keepReferences: keepRefs,
        query: `${userMsg} ${quotedSelection}`,
        focusPages,
        includeBrief: true,
      })
    : "";

  const paperBlock = paper
    ? `\n[현재 논문]\n제목: ${paper.title}\n저자: ${paper.authors}\n${smartContext}\n`
    : "";

  const quoteBlock = quotedSelection
    ? `\n[사용자가 PDF에서 드래그해 첨부한 원문 구절${quotedPage ? ` (${quotedPage}페이지)` : ""}]\n"""${quotedSelection}"""\n`
    : "";

  return `${buildLinerSystemRules(settings)}
${paperBlock}
[이전 대화 맥락]
${histBlock}
${quoteBlock}
[사용자 질문]
${userMsg}

[응답 방식 — Intent Blending (§3 상황 C) & 해독 기준 (§2.B / §2.C)]
- **명시적 단일 지시**(예: "이 문단 번역해", "3줄로 요약해", "수치만 뽑아줘")에는 불필요한 부연·소제목 없이 요청한 작업만 정밀하게 수행하세요.
- **복합·모호 질의**(예: "이게 왜 되는 거야?", "앞 가정이랑 충돌?", 그림/표/수식 질문, 실전 이식성 타진)에는 고정 템플릿을 강제하지 말고, 원문 복원·전후 논리 대조·3계층 설명(Layer 1 본질 → Layer 2 Baseline 대비 → Layer 3 구체 작동·경계 조건)·실패 경계 중 사용자의 인지 병목 해소에 필요한 성분만 자연스러운 논증 흐름으로 배합하세요.
- **시각자료·수식 질문 시**:
  - 수식/손실함수 → 기호 낭독 대신 각 항이 강제하는 물리·기하·통계적 상태로 번역.
  - 아키텍처 Figure → 전체 입출력 → 데이터/텐서 차원 변환 → Trainable vs Frozen 모듈 → 대응 수식/섹션 매핑.
  - 그래프/Plot → X·Y축 물리량·스케일 → 분산/신뢰구간 → 변곡점·수렴·임계 조건.
  - 비교/Ablation Table → Baseline 행·우열 방향 → 단일 통제 변수 증감폭(Delta)·연산량 공정성 판독.
- 드래그 구절이 있으면 깨진 줄바꿈·단어 절단·수식 노이즈를 원문 문맥으로 복원하고, 전체 브리프의 기호 정의·베이스라인과 연결해 답하세요. 문장마다 근거 페이지 \`[페이지번호]\`를 남기고 핵심 개념은 \`[[용어]]\`로 감싸며, 마지막에 \`---FOLLOWUPS---\`와 후속 질문 3개를 반드시 출력하세요.`;
}

export function buildInlineSelectionPrompt(mode, selectedText, pageNumber, paper, settings = {}) {
  const title = paper?.title || "학술 논문";
  const compactBrief = (
    paper?.paper_brief ||
    buildHeuristicPaperBrief(paper) ||
    ""
  )
    .trim()
    .slice(0, 1100);

  let pageContext = "";
  if (paper?.full_text) {
    const marker = `[Page ${pageNumber}]`;
    const pos = paper.full_text.indexOf(marker);
    pageContext =
      pos !== -1
        ? paper.full_text.slice(Math.max(0, pos - 700), pos + 2800)
        : paper.full_text.slice(0, 2800);
  }

  const briefBlock = compactBrief
    ? `\n[논문 전체 구조 브리프 (기호·전역 맥락)]:\n${compactBrief}\n`
    : "";

  if (mode === "translate") {
    return `당신은 학술 논문 전문 번역 엔진(Liner AI)입니다. 도구를 절대 호출하지 말고 즉시 번역문만 출력하세요.

[논문 제목]: ${title} (${pageNumber}페이지)
${briefBlock}
[주변 페이지 문맥(참고용)]:
${pageContext}

[번역할 원문 구절]:
"""${selectedText}"""

[작성 지침 — 무손실 학술 번역 (§4.2)]
1. 선택된 원문 구절만을 학술적으로 정확하고 건조한 한국어 분석 보고서체(\`~합니다/~입니다\`)로 번역하세요. 임의 축약, 의역을 빙자한 생략, 논리 한정어 누락을 절대 금지합니다.
2. 복사 과정에서 깨진 줄바꿈·단어 절단·수식 노이즈는 주변 문맥으로 복원해 반영하세요.
3. 핵심 전문 용어는 첫 등장 시 \`한국어(English Original)\` 형태로 병기하세요.
4. \`\\cite{}\`, \`\\ref{}\`, \`\\textbf{}\` 같은 원시 LaTeX 문법을 노출하지 말고, 수식·기호는 \`$...$\` LaTeX로 정돈하세요.
5. 인사말이나 부연 제목 없이 번역 문단만 출력한 뒤, 단독 줄 \`---FOLLOWUPS---\`와 후속 질문 3개(핵심어 1개를 \`[[핵심어]]\`로 감싸기)를 작성하세요.`;
  }

  return `당신은 학술 논문 구절 해체 엔진(Liner AI Senior Research Analyst)입니다. 도구를 절대 호출하지 말고 즉시 해설만 출력하세요.

[논문 제목]: ${title} (${pageNumber}페이지)
${briefBlock}
[주변 페이지 문맥]:
${pageContext}

[사용자가 드래그한 원문 구절]:
"""${selectedText}"""

[작성 지침 — 라이너 인라인 구절 해설 표준]
1. 제목·머리말·글머리 기호·인사말 없이 **단 하나의 고밀도 분석 문단(5~7문장, 340~520자 내외)** 으로 작성하고 첫 문장부터 핵심 명제로 진입하세요(\`~합니다/~입니다\`체).
2. 핵심 전문 용어는 첫 등장 시 \`한국어(English Original)\` 형태로 병기하세요.
3. 구절 속 지시어(\`this\`, \`these\`, \`the first two axes\`, \`Table 1\`, \`Eq. (3)\`, 수식 변수·기호 등)는 주변 문맥과 논문 전체 브리프를 역추적해 구체적 대상을 해소하고, 수식·표의 단순 동어반복(기호/숫자 낭독) 대신 물리적·기하학적·인과적 의미와 베이스라인 대비 차이를 짚으세요.
4. 원문에 생략된 조건이 있다면 추측으로 메우지 말고 생략 사실을 짧게 명시하세요. 수식·기호는 \`$...$\` LaTeX로 감싸고, 깨진 원시 LaTeX 문법과 인라인 본문 내 \`[[...]]\`는 절대 쓰지 마세요.
5. 마지막에 단독 줄 \`---FOLLOWUPS---\`를 출력한 뒤, 심화 질문 3개를 \`- \` 목록으로 작성하세요(각 질문 내 핵심 개념어 1개를 \`[[핵심어]]\`로 감싸기).`;
}

export function buildTermExplanationPrompt(term, paper) {
  const title = paper?.title || "";
  const compactBrief = (
    paper?.paper_brief ||
    buildHeuristicPaperBrief(paper) ||
    ""
  )
    .trim()
    .slice(0, 1000);

  // Extract up to 3 actual occurrence snippets of `term` across full_text (not just first page)
  const snippets = [];
  const fullText = paper?.full_text || "";
  const needle = String(term || "").trim();
  if (fullText && needle.length >= 2) {
    const escapedNeedle = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(escapedNeedle, "gi");
    let m;
    while ((m = re.exec(fullText)) !== null && snippets.length < 3) {
      const start = Math.max(0, m.index - 220);
      const end = Math.min(fullText.length, m.index + needle.length + 280);
      const snippet = fullText.slice(start, end).replace(/\s+/g, " ").trim();
      // Avoid near-duplicate overlapping windows
      if (!snippets.some((s) => s.slice(0, 60) === snippet.slice(0, 60))) {
        snippets.push(snippet);
      }
      re.lastIndex = Math.max(re.lastIndex, end - 40);
    }
  }

  const contextBlock = snippets.length
    ? `[본문 내 '${term}' 등장 문맥]\n${snippets.map((s, i) => `(${i + 1}) ...${s}...`).join("\n")}`
    : `[논문 앞부분 문맥]\n${(paper?.paragraphs || [])
        .slice(0, 4)
        .map((p) => p.text || "")
        .join("\n")
        .slice(0, 1800)}`;

  return `당신은 학술 용어 해체 엔진(Liner AI)입니다. 도구를 절대 호출하지 말고 즉시 답변하세요.

[논문 제목]: ${title}
${compactBrief ? `[논문 전체 구조 브리프]:\n${compactBrief}\n` : ""}
${contextBlock}

[선택된 용어]: ${term}

[작성 지침 — 라이너 용어 사이드 패널 표준]
1. 제목이나 인사말 없이 바로 \`${term}은(는) ...\`으로 시작하여, 이 개념의 본질적 정의(기존 방식과의 차이 포함)와 **이 논문에서 맡는 구체적인 역할**을 2~3문장(140~240자 내외)의 단 한 문단으로 명료하게 분석하세요(\`~합니다/~입니다\`체). 수식 기호는 \`$...$\`로 감싸고 원시 LaTeX 코드는 노출하지 마세요.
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
      "label": "대분류 1 (예: 선행 병목 및 문제)",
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

// ---------- Thread Naming & General Academic Q&A Helpers ----------

export const DEFAULT_THREAD_TITLES = new Set([
  "",
  "논문 속독",
  "새 스레드",
  "새 학술 스레드",
  "제목 없는 스레드",
]);

export function isDefaultThreadTitle(title = "") {
  return DEFAULT_THREAD_TITLES.has(String(title || "").trim());
}

function truncateAtWordBoundary(str = "", maxLen = 46) {
  const clean = String(str || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen);
  const lastSpace = sliced.lastIndexOf(" ");
  if (lastSpace >= Math.floor(maxLen * 0.58)) {
    return `${sliced.slice(0, lastSpace).replace(/[,:;.\-–—]+$/, "")}…`;
  }
  return `${sliced.replace(/[,:;.\-–—]+$/, "")}…`;
}

export function formatCleanPaperThreadTitle(paperOrTitle, maxLen = 46) {
  const raw =
    typeof paperOrTitle === "string"
      ? paperOrTitle
      : paperOrTitle?.title || paperOrTitle?.filename || "";
  const cleaned = String(raw || "")
    .replace(/\.pdf$/i, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "새 스레드";
  return truncateAtWordBoundary(cleaned, maxLen);
}

function extractShortPaperTag(paper) {
  const raw = String(paper?.title || paper?.filename || "")
    .replace(/\.pdf$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!raw) return "";
  const colonIdx = raw.indexOf(":");
  if (colonIdx >= 2 && colonIdx <= 18) {
    return raw.slice(0, colonIdx).trim();
  }
  return truncateAtWordBoundary(raw, 22);
}

const SKILL_TITLE_SUFFIX = {
  quick_summary: "1분 핵심 요약",
  study_kickoff: "독해 브리핑",
  paragraph_start: "문단별 정독",
  paragraph_next: "문단별 정독",
  paragraph_prev: "문단별 정독",
  paragraph_jump: "문단별 정독",
  peer_review: "원고 피어 리뷰",
  citation_verify: "인용 및 수치 검증",
  add_citation: "참고문헌 · 인용 생성",
  math_explain: "핵심 수식 해부",
};

export function buildInstantThreadTitle({ message = "", skill = "auto", paper = null } = {}) {
  const paperTag = paper ? extractShortPaperTag(paper) : "";
  const skillSuffix = SKILL_TITLE_SUFFIX[skill];

  if (skillSuffix) {
    return paperTag ? `${paperTag} · ${skillSuffix}` : skillSuffix;
  }

  let cleanedMsg = String(message || "")
    .replace(/https?:\/\/\S+/gi, (u) => {
      const mAx = u.match(/(\d{4}\.\d{4,5}(?:v\d+)?)/);
      return mAx ? `arXiv:${mAx[1]}` : "";
    })
    .replace(/^\/[a-z\-가-힣]+\s*/i, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/["'`#*_\[\]]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

  cleanedMsg = cleanedMsg
    .replace(
      /\s*(?:에\s*대해(?:서)?\s*)?(?:자세히\s*|쉽게\s*|간단히\s*|빠르게\s*)?(?:설명해\s*줘|정리해\s*줘|알려\s*줘|분석해\s*줘|요약해\s*줘|비교해\s*줘|풀어\s*줘|부탁해(?:요)?|해\s*줘|해\s*주세요|알려\s*주세요|설명해\s*주세요)[.?!]*$/i,
      ""
    )
    .replace(/([가-힣A-Za-z0-9)])(?:을|를)$/, "$1")
    .replace(/[?!.]+$/, "")
    .trim();

  if (!cleanedMsg) {
    return paper ? formatCleanPaperThreadTitle(paper, 44) : "새 학술 스레드";
  }

  if (
    paperTag &&
    cleanedMsg.length <= 24 &&
    !cleanedMsg.toLowerCase().includes(paperTag.toLowerCase())
  ) {
    return truncateAtWordBoundary(`${paperTag} · ${cleanedMsg}`, 42);
  }

  return truncateAtWordBoundary(cleanedMsg, 38);
}

export function buildThreadTitlePrompt({
  userMsg = "",
  assistantBody = "",
  paperTitle = "",
  skill = "qa",
} = {}) {
  const answerSnippet = String(assistantBody || "")
    .replace(/\[\[([^\[\]]+)\]\]/g, "$1")
    .replace(/\$\$[\s\S]+?\$\$/g, " ")
    .replace(/[#*`>]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);

  return `도구를 절대 호출하지 말고, 아래 학술 리서치 대화의 핵심 주제를 나타내는 **라이너(Liner) 스타일 스레드 제목 한 줄**만 출력하세요.

[규칙]
- 따옴표, 마침표, 마크다운 기호(\`#\`, \`*\`, \`[]\`), \`제목:\` 접두어 없이 **순수 제목 텍스트 한 줄(12~26자 내외)**만 출력하세요.
- 서술형 문장("~에 대한 설명입니다", "~알아보기") 대신 명사구 중심 학술 제목으로 압축하세요.
- 특정 논문을 다루는 경우 약칭/핵심 모델명과 질문 주제를 결합하세요 (예: \`POIL 안정 동적 시스템 원샷 모방학습\`, \`POIL 리아푸노프 안정성 수식 해부\`, \`Diffusion Policy vs 동적 시스템 제어\`).

${paperTitle ? `[연결 논문]: ${paperTitle}\n` : ""}[작업 유형]: ${skill}
[사용자 첫 질문]: ${String(userMsg || "").slice(0, 260)}
[답변 요약]: ${answerSnippet}`;
}

export function sanitizeGeneratedThreadTitle(raw = "") {
  let s = String(raw || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean) || "";

  s = s
    .replace(/^```[\w]*\s*/i, "")
    .replace(/\s*```$/i, "")
    .replace(/^(?:제목|스레드\s*제목|Title)\s*[:：\-]\s*/i, "")
    .replace(/^["'“”‘’「」『』]+|["'“”‘’「」『』]+$/g, "")
    .replace(/\[\[([^\[\]]+)\]\]/g, "$1")
    .replace(/[#*_`~]+/g, "")
    .replace(/[.。!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (s.length < 3) return "";
  if (s.length > 44) {
    s = truncateAtWordBoundary(s, 42);
  }
  return s;
}

export function buildGeneralResearchQaPrompt(history = [], userMsg = "", settings = {}) {
  const histBlock = (history || [])
    .slice(-6)
    .map((m) => `${m.role === "user" ? "사용자" : "AI"}: ${(m.content || "").slice(0, 800)}`)
    .join("\n");

  return `너는 학술 연구·수식·아키텍처·실험 설계를 해체하고 검증하는 시니어 리서치 엔진 **Liner AI**다. 스스로를 제미나이나 비서로 지칭하지 않으며 아래 원칙을 준수한다:

1. **도구 호출 금지**: 어떤 도구도 호출하지 말고 즉시 학술적·공학적으로 정밀한 답변을 출력하세요.
2. **건조한 애널리스트 어조 & 명제 선행(Claim-First)**:
   - 인사말, 공감, 서론 메타 발언을 제거하고 첫 문장부터 핵심 판단 명제로 진입하세요.
   - ${buildLangAndDepthDirective(settings)}
3. **Scholinar UI 프로토콜**:
   - 본문 중 심화 탐색 가치가 높은 핵심 학술 용어·기법(3~6개)은 이중 대괄호 \`[[용어]]\`로 감싸세요(단, 마크다운 제목 \`#\` 줄이나 수식 내부에는 절대 넣지 마세요).
   - 인라인 수식은 \`$...$\`, 독립 수식은 위아래 빈 줄을 둔 \`$$...$$\`로 정확히 표기하세요. 현재 첨부된 PDF가 없으므로 임의의 페이지 번호 \`[1]\`은 표기하지 마세요.
   - 답변 맨 마지막에 단독 줄 \`---FOLLOWUPS---\`를 출력한 뒤, 후속 심화 질문 3개를 \`- \` 목록으로 작성하세요(각 질문 내 핵심 개념어 1~2개는 \`[[키워드]]\`로 감싸기).

${histBlock ? `[이전 대화 맥락]\n${histBlock}\n\n` : ""}[사용자 연구 질문]
${userMsg}`;
}
