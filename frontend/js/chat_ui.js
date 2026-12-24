import { marked } from "/vendor/marked/lib/marked.esm.js";
import DOMPurify from "/vendor/dompurify/dist/purify.es.mjs";
import katex from "/vendor/katex/katex.mjs";

marked.setOptions({
  gfm: true,
  breaks: true,
});

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Heals incomplete trailing Markdown / LaTeX / [[term]] tokens during live streaming
 * so the user NEVER sees broken raw delimiters mid-sentence.
 */
function healStreamingSyntax(raw) {
  let s = String(raw || "");

  // 1. Hide trailing partial ---FOLLOWUPS--- marker
  s = s.replace(/\n?-{1,3}(?:F(?:O(?:L(?:L(?:O(?:W(?:U(?:P(?:S(?:-{0,3})?)?)?)?)?)?)?)?)?)?$/, "");

  // 2. Unwrap trailing unclosed [[term... into plain text while typing
  const lastOpenTerm = s.lastIndexOf("[[");
  if (lastOpenTerm !== -1 && s.indexOf("]]", lastOpenTerm) === -1) {
    s = s.slice(0, lastOpenTerm) + s.slice(lastOpenTerm + 2);
  }

  // 3. Auto-close unclosed fenced code block ```
  const fenceMatches = s.match(/```/g);
  if (fenceMatches && fenceMatches.length % 2 === 1) {
    return s + "\n```";
  }

  // 4. Auto-close unclosed display math $$ or \[
  const blockDollarMatches = s.match(/\$\$/g);
  if (blockDollarMatches && blockDollarMatches.length % 2 === 1) {
    s += "$$";
  }
  const openBracketMath = (s.match(/\\\[/g) || []).length;
  const closeBracketMath = (s.match(/\\\]/g) || []).length;
  if (openBracketMath > closeBracketMath) {
    s += "\\]";
  }

  // 5. Auto-close unclosed inline \( ... \) or $ ... $ on the final line
  const lastNewline = s.lastIndexOf("\n");
  const tailLine = s.slice(lastNewline + 1);
  const openParenMath = (tailLine.match(/\\\(/g) || []).length;
  const closeParenMath = (tailLine.match(/\\\)/g) || []).length;
  if (openParenMath > closeParenMath) {
    s += "\\)";
  } else {
    // Count single unescaped $ on tailLine (excluding $$)
    const strippedDouble = tailLine.replace(/\$\$/g, "");
    const singleDollars = strippedDouble.match(/(?<!\\)\$/g);
    if (singleDollars && singleDollars.length % 2 === 1) {
      s += "$";
    }
  }

  // 6. Auto-close dangling ** bold on the final line
  const tailAfterMath = s.slice(s.lastIndexOf("\n") + 1);
  const boldMarkers = tailAfterMath.match(/\*\*/g);
  if (boldMarkers && boldMarkers.length % 2 === 1 && !tailAfterMath.endsWith("**")) {
    s += "**";
  }

  return s;
}

function safeRenderKatex(tex, displayMode) {
  const cleaned = String(tex || "").trim();
  if (!cleaned) return "";
  try {
    return katex.renderToString(cleaned, {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      output: "htmlAndMathml",
    });
  } catch {
    return `<code>${escapeHtml(cleaned)}</code>`;
  }
}

/**
 * Bulletproof Academic Markdown + KaTeX LaTeX + Liner [[Key Term]] + [Page] Renderer.
 * Protects code -> extracts & renders LaTeX -> extracts terms & citations -> parses Markdown -> restores all.
 */
export function renderAcademicMarkdown(mdText, { isStreaming = false } = {}) {
  if (!mdText) return "";

  let working = isStreaming ? healStreamingSyntax(mdText) : String(mdText);

  /** @type {string[]} */
  const codeStore = [];
  /** @type {string[]} */
  const mathStore = [];
  /** @type {string[]} */
  const termStore = [];
  /** @type {number[][]} */
  const citeStore = [];

  // 1. Protect fenced code blocks and inline code spans first
  working = working.replace(/```[\s\S]*?```/g, (m) => {
    const idx = codeStore.length;
    codeStore.push(m);
    return `@@SCHCODE_${idx}@@`;
  });
  working = working.replace(/`[^`\n]+`/g, (m) => {
    const idx = codeStore.length;
    codeStore.push(m);
    return `@@SCHCODE_${idx}@@`;
  });

  // 2. Extract Display Math: $$...$$ and \[...\]
  working = working.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => {
    const idx = mathStore.length;
    mathStore.push(`<div class="liner-math-block">${safeRenderKatex(tex, true)}</div>`);
    return `\n\n@@SCHMATH_${idx}@@\n\n`;
  });
  working = working.replace(/\\\[([\s\S]+?)\\\]/g, (_, tex) => {
    const idx = mathStore.length;
    mathStore.push(`<div class="liner-math-block">${safeRenderKatex(tex, true)}</div>`);
    return `\n\n@@SCHMATH_${idx}@@\n\n`;
  });

  // 3. Extract Inline Math: \(...\) and $...$ (ignoring plain currency like $100 without closing $)
  working = working.replace(/\\\(([\s\S]+?)\\\)/g, (_, tex) => {
    const idx = mathStore.length;
    mathStore.push(`<span class="liner-math-inline">${safeRenderKatex(tex, false)}</span>`);
    return `@@SCHMATH_${idx}@@`;
  });
  working = working.replace(
    /(?<!\\|\$)\$(?!\s|\$)([^\$\n]{1,240}?)(?<!\s|\\)\$(?!\$)/g,
    (full, tex) => {
      // Avoid false-positive currency pairs like "$10 and $20"
      if (/^\d+(?:[.,]\d+)?\s+[a-zA-Z]/.test(tex)) return full;
      const idx = mathStore.length;
      mathStore.push(`<span class="liner-math-inline">${safeRenderKatex(tex, false)}</span>`);
      return `@@SCHMATH_${idx}@@`;
    }
  );

  // 4. Extract [[Key Terms]]
  working = working.replace(/\[\[([^\[\]\n]{1,70})\]\]/g, (_, term) => {
    const idx = termStore.length;
    termStore.push(term.trim());
    return `@@SCHTERM_${idx}@@`;
  });

  // 5. Extract [1], [p.2], [1, 4, 5] page citations
  working = working.replace(
    /\[(?:p\.?\s*)?(\d{1,3}(?:\s*,\s*\d{1,3})*)\]/gi,
    (full, nums) => {
      const pages = nums
        .split(",")
        .map((n) => parseInt(n.trim(), 10))
        .filter((n) => !isNaN(n) && n >= 1 && n <= 500);
      if (!pages.length) return full;
      const idx = citeStore.length;
      citeStore.push(pages);
      return `@@SCHCITE_${idx}@@`;
    }
  );

  // 6. Restore code blocks before Markdown parsing
  working = working.replace(/@@SCHCODE_(\d+)@@/g, (_, i) => codeStore[Number(i)] || "");

  // 7. Parse Markdown & Sanitize
  const rawHtml = marked.parse(working);
  let safeHtml = DOMPurify.sanitize(rawHtml, {
    USE_PROFILES: { html: true },
  });

  // 8. Inject pre-rendered KaTeX HTML, Olive Key-Term Links, and Page Citation Chips
  safeHtml = safeHtml.replace(/@@SCHMATH_(\d+)@@/g, (_, i) => mathStore[Number(i)] || "");

  safeHtml = safeHtml.replace(/@@SCHTERM_(\d+)@@/g, (_, i) => {
    const term = termStore[Number(i)] || "";
    const esc = escapeHtml(term);
    return `<button type="button" class="key-term-link" data-key-term="${esc}">${esc}</button>`;
  });

  safeHtml = safeHtml.replace(/@@SCHCITE_(\d+)@@/g, (_, i) => {
    const pages = citeStore[Number(i)] || [];
    return pages
      .map(
        (p) =>
          `<button type="button" class="page-cite-chip" data-cite-page="${p}">${p}</button>`
      )
      .join("");
  });

  // 9. Inject one-click copy button into fenced code blocks (<pre>)
  safeHtml = safeHtml.replace(
    /<pre(\b[^>]*)>/gi,
    `<pre$1><button type="button" class="code-copy-btn" title="코드 복사">복사</button>`
  );

  return safeHtml;
}

/**
 * Renders follow-up question label with [[olive terms]], inline $math$, and `code` cleanly formatted.
 */
export function renderFollowupLabelHtml(rawQuestion) {
  /** @type {string[]} */
  const mathParts = [];
  let s = String(rawQuestion || "");

  s = s.replace(/\\\(([\s\S]+?)\\\)/g, (_, tex) => {
    const idx = mathParts.length;
    mathParts.push(safeRenderKatex(tex, false));
    return `@@FMATH_${idx}@@`;
  });
  s = s.replace(/(?<!\\|\$)\$(?!\s)([^\$\n]+?)(?<!\s|\\)\$(?!\$)/g, (_, tex) => {
    const idx = mathParts.length;
    mathParts.push(safeRenderKatex(tex, false));
    return `@@FMATH_${idx}@@`;
  });

  let escaped = escapeHtml(s);
  escaped = escaped.replace(/\[\[([^\[\]]+)\]\]/g, (_, term) => {
    return `<span class="fup-olive-term">${term}</span>`;
  });
  escaped = escaped.replace(/`([^`]+)`/g, (_, code) => {
    return `<code class="fup-code">${code}</code>`;
  });
  escaped = escaped.replace(/@@FMATH_(\d+)@@/g, (_, i) => mathParts[Number(i)] || "");
  return escaped;
}

export function stripMarkupForPlainPrompt(rawQuestion) {
  return String(rawQuestion || "")
    .replace(/\[\[([^\[\]]+)\]\]/g, "$1")
    .trim();
}

// ---------- Crisp 1.5px Monochrome / Olive Liner SVGs ----------

const SVG_DOC_PLUS_OLIVE = `<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M11.5 2.5H5.5a1.5 1.5 0 0 0-1.5 1.5v12a1.5 1.5 0 0 0 1.5 1.5h6"/>
  <path d="M11.5 2.5L15.5 6.5V10"/>
  <path d="M11.5 2.5v4h4"/>
  <path d="M15 13v4M13 15h4"/>
</svg>`;

const SVG_MINDMAP_OLIVE = `<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <rect x="2.5" y="8" width="4" height="4" rx="1"/>
  <rect x="13.5" y="3.5" width="4" height="3.5" rx="0.8"/>
  <rect x="13.5" y="13" width="4" height="3.5" rx="0.8"/>
  <path d="M6.5 10h3.2M9.7 10V5.25h3.8M9.7 10v4.75h3.8"/>
</svg>`;

const SVG_THUMB_UP = `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M6.5 9.5v7H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1h2.5Zm0 0 3.1-5.4a1.4 1.4 0 0 1 2.6.7V8h3.3a1.5 1.5 0 0 1 1.47 1.8l-1 5.5a1.5 1.5 0 0 1-1.47 1.2H6.5"/>
</svg>`;

const SVG_THUMB_DOWN = `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M13.5 10.5v-7H16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-2.5Zm0 0-3.1 5.4a1.4 1.4 0 0 1-2.6-.7V12H4.5a1.5 1.5 0 0 1-1.47-1.8l1-5.5A1.5 1.5 0 0 1 5.5 3.5h8"/>
</svg>`;

const SVG_COPY = `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <rect x="7" y="7" width="9.5" height="9.5" rx="1.8"/>
  <path d="M13 7V4.8A1.8 1.8 0 0 0 11.2 3H4.8A1.8 1.8 0 0 0 3 4.8v6.4A1.8 1.8 0 0 0 4.8 13H7"/>
</svg>`;

const SVG_SPEAKER = `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M9.5 4.5 5.8 7.5H3.2v5h2.6l3.7 3V4.5Z"/>
  <path d="M13 7.3a3.8 3.8 0 0 1 0 5.4M15.3 5.2a6.8 6.8 0 0 1 0 9.6"/>
</svg>`;

const SVG_PAPERCLIP = `<svg viewBox="0 0 20 20" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
  <path d="m13.8 6.5-5.6 5.6a2 2 0 0 0 2.8 2.8l6-6a4 4 0 0 0-5.7-5.7l-6.1 6.1a6 6 0 0 0 8.5 8.5l5.1-5.1"/>
</svg>`;

const SVG_REGEN = `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M16.2 10a6.2 6.2 0 1 1-1.8-4.4"/>
  <path d="M16.2 3.8v3.6h-3.6"/>
</svg>`;

const SVG_CHEVRON_RIGHT = `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
  <path d="m6 3.5 4.5 4.5L6 12.5"/>
</svg>`;

export function createUserMessageElement(msg, { onOpenPaper }) {
  const wrap = document.createElement("div");
  wrap.className = "msg-user-wrap msg-enter";
  if (msg?.id) {
    wrap.dataset.msgId = String(msg.id);
  }

  const meta = msg.meta || {};
  if (meta.quoted_selection) {
    const q = document.createElement("div");
    q.className = "msg-user-quote";
    const pageTag = meta.quoted_page ? ` · ${meta.quoted_page}p` : "";
    q.textContent = `"${meta.quoted_selection.slice(0, 220)}${
      meta.quoted_selection.length > 220 ? "..." : ""
    }"${pageTag}`;
    wrap.appendChild(q);
  }

  const bubble = document.createElement("div");
  bubble.className = "msg-user-bubble";
  bubble.textContent = msg.content;
  wrap.appendChild(bubble);

  if (meta.attached_paper) {
    const att = document.createElement("div");
    att.className = "msg-user-attachment";
    att.innerHTML = `
      <span class="att-count-label">${SVG_PAPERCLIP} 1개 선택됨 ⌃</span>
      <div class="attached-pdf-chip" data-paper-preview="${escapeHtml(
        meta.attached_paper.id
      )}" title="${escapeHtml(meta.attached_paper.filename)}">
        <span class="pdf-badge-icon">PDF</span>
        <span class="truncate-text">${escapeHtml(
          meta.attached_paper.title || meta.attached_paper.filename
        )}</span>
      </div>
    `;
    att.querySelector(".attached-pdf-chip")?.addEventListener("click", () => {
      onOpenPaper?.(meta.attached_paper.id);
    });
    wrap.appendChild(att);
  }

  return wrap;
}

export function createAssistantMessageShell({
  initialPaper = null,
  startedAtMs = null,
  onOpenPaper,
  onSaveDoc,
  onCreateMindmap,
  onSpeakText,
  onAskFollowup,
  onRegenerate,
  onCopySuccess,
}) {
  const wrap = document.createElement("div");
  wrap.className = "msg-assistant-wrap msg-enter";

  // 1. "읽음 [PDF] ..." row (exact match to Liner Frame 1 & Frame 30)
  const readRow = document.createElement("div");
  readRow.className = "read-source-row hidden";
  wrap.appendChild(readRow);

  // 2. "추론 중... / 추론 완료 ›" badge + collapsible thoughts
  const reasoningBadge = document.createElement("div");
  reasoningBadge.className = "reasoning-badge is-thinking";
  reasoningBadge.innerHTML = `<span class="reasoning-text">추론 중...</span>`;
  wrap.appendChild(reasoningBadge);

  const reasoningDetail = document.createElement("div");
  reasoningDetail.className = "reasoning-detail hidden";
  wrap.appendChild(reasoningDetail);

  reasoningBadge.addEventListener("click", () => {
    if (reasoningDetail.textContent.trim()) {
      reasoningDetail.classList.toggle("hidden");
      reasoningBadge.classList.toggle("expanded");
    }
  });

  // Live reasoning timer while waiting for first token
  const thinkStartMs =
    startedAtMs && Number.isFinite(startedAtMs)
      ? performance.now() - Math.max(0, Date.now() - startedAtMs)
      : performance.now();
  let reasoningDoneFlag = false;
  let reasoningMeta = { model: "", think_level: "" };
  const formatThinkTier = (lv) => {
    const map = { off: "Off", low: "Low", medium: "Medium", high: "High", xhigh: "XHigh" };
    return map[String(lv || "").toLowerCase()] || "";
  };
  const thinkTimer = setInterval(() => {
    if (reasoningDoneFlag) {
      clearInterval(thinkTimer);
      return;
    }
    const sec = ((performance.now() - thinkStartMs) / 1000).toFixed(1);
    const span = reasoningBadge.querySelector(".reasoning-text");
    const tier = formatThinkTier(reasoningMeta.think_level);
    if (span) {
      span.textContent = tier ? `추론 중 · ${tier} · ${sec}초` : `추론 중 · ${sec}초`;
    }
  }, 200);

  // 3. Main Markdown + KaTeX Prose container
  const proseEl = document.createElement("div");
  proseEl.className = "msg-prose";
  wrap.appendChild(proseEl);

  // 4. Artifact Action Cards ("답변을 새 문서로 저장", "마인드맵으로 시각화")
  const actionsWrap = document.createElement("div");
  actionsWrap.className = "msg-artifact-actions hidden";
  actionsWrap.innerHTML = `
    <button type="button" class="artifact-action-card" data-act="save-doc">
      <span class="art-card-icon">${SVG_DOC_PLUS_OLIVE}</span>
      <div class="art-card-texts">
        <strong>답변을 새 문서로 저장</strong>
        <span>답변을 인용과 함께 문서에 저장해보세요</span>
      </div>
    </button>
    <button type="button" class="artifact-action-card" data-act="mindmap">
      <span class="art-card-icon">${SVG_MINDMAP_OLIVE}</span>
      <div class="art-card-texts">
        <strong>마인드맵으로 시각화</strong>
        <span>답변을 마인드맵으로 정리해보세요</span>
      </div>
    </button>
  `;
  wrap.appendChild(actionsWrap);

  // 5. Utility / Feedback Row ("(PDF) 1개 출처   👍   👎   📋   🔊")
  const utilRow = document.createElement("div");
  utilRow.className = "msg-utility-row hidden";
  wrap.appendChild(utilRow);

  // 6. Suggested Follow-up Questions ("논문의 핵심을 더 살펴볼까요?")
  const followupWrap = document.createElement("div");
  followupWrap.className = "followup-section hidden";
  followupWrap.innerHTML = `
    <div class="followup-heading">논문의 핵심을 더 살펴볼까요?</div>
    <div class="followup-cards"></div>
  `;
  wrap.appendChild(followupWrap);

  let currentMarkdown = "";
  let currentThinking = "";
  let boundPaper = initialPaper;
  let rafScheduled = false;

  function setReadPaper(paperInfo) {
    if (!paperInfo) return;
    boundPaper = paperInfo;
    readRow.classList.remove("hidden");
    const displayName = paperInfo.filename || `${paperInfo.title}.pdf`;
    readRow.innerHTML = `
      <span>읽음</span>
      <span class="pdf-badge-icon">PDF</span>
      <a class="read-source-link" data-paper-preview="${escapeHtml(
        paperInfo.id
      )}">${escapeHtml(displayName)}</a>
    `;
    readRow.querySelector(".read-source-link")?.addEventListener("click", (e) => {
      e.preventDefault();
      onOpenPaper?.(paperInfo.id);
    });
  }

  if (initialPaper) {
    setReadPaper(initialPaper);
  }

  function setReasoningMeta({ model = "", think_level = "" } = {}) {
    if (model) reasoningMeta.model = model;
    if (think_level) reasoningMeta.think_level = think_level;
    const tier = formatThinkTier(reasoningMeta.think_level);
    if (!reasoningDoneFlag) {
      const span = reasoningBadge.querySelector(".reasoning-text");
      if (span) {
        const sec = ((performance.now() - thinkStartMs) / 1000).toFixed(1);
        span.textContent = tier ? `추론 중 · ${tier} · ${sec}초` : `추론 중 · ${sec}초`;
      }
    }
  }

  function appendThinking(delta) {
    currentThinking += delta;
    reasoningDetail.textContent = currentThinking;
  }

  function markReasoningDone(elapsedSec) {
    reasoningDoneFlag = true;
    clearInterval(thinkTimer);
    reasoningBadge.classList.remove("is-thinking");
    const tier = formatThinkTier(reasoningMeta.think_level);
    const metaDesc = [reasoningMeta.model, tier ? `Think ${tier}` : ""].filter(Boolean).join(" · ");
    reasoningBadge.innerHTML = `<span class="reasoning-text">추론 완료</span>${SVG_CHEVRON_RIGHT}`;
    reasoningBadge.title = [metaDesc, elapsedSec ? `${elapsedSec}초` : ""].filter(Boolean).join(" — ") || "추론 과정 보기";
    if (!currentThinking) {
      const parts = ["논문 문맥 분석 및 추론 완료"];
      if (metaDesc) parts.push(`[${metaDesc}]`);
      if (elapsedSec) parts.push(`(${elapsedSec}초)`);
      reasoningDetail.textContent = parts.join(" ");
    }
  }

  function markStopped(elapsedSec) {
    reasoningDoneFlag = true;
    clearInterval(thinkTimer);
    reasoningBadge.classList.remove("is-thinking");
    const hasThought = Boolean(currentThinking.trim());
    reasoningBadge.innerHTML = hasThought
      ? `<span class="reasoning-text">생성 중지됨</span>${SVG_CHEVRON_RIGHT}`
      : `<span class="reasoning-text">생성 중지됨</span>`;
    reasoningBadge.title = elapsedSec ? `생성 중지됨 (${elapsedSec}초)` : "생성 중지됨";
    if (!currentMarkdown.trim()) {
      proseEl.innerHTML = `<p style="color:var(--text-muted);font-size:13.2px;">답변 생성이 중지되었습니다.</p>`;
    }
  }

  function flushStreamingRender() {
    rafScheduled = false;
    proseEl.innerHTML = renderAcademicMarkdown(currentMarkdown, { isStreaming: true });
  }

  function setMarkdown(md, isStreaming = false) {
    currentMarkdown = md;
    proseEl.innerHTML = renderAcademicMarkdown(currentMarkdown, { isStreaming });
  }

  function appendDelta(delta) {
    if (!reasoningDoneFlag) {
      markReasoningDone(((performance.now() - thinkStartMs) / 1000).toFixed(1));
    }
    currentMarkdown += delta;
    if (!rafScheduled) {
      rafScheduled = true;
      requestAnimationFrame(flushStreamingRender);
    }
  }

  function finalize({ content, followups = [], thinking = "", meta = {} }) {
    reasoningDoneFlag = true;
    clearInterval(thinkTimer);
    if (content) {
      setMarkdown(content, false);
    } else if (currentMarkdown) {
      setMarkdown(currentMarkdown, false);
    }
    if (thinking) {
      currentThinking = thinking;
      reasoningDetail.textContent = thinking;
    }
    if (meta.read_paper) {
      setReadPaper(meta.read_paper);
    }
    if (meta.effective_model || meta.effective_think) {
      setReasoningMeta({
        model: meta.effective_model || reasoningMeta.model,
        think_level: meta.effective_think || reasoningMeta.think_level,
      });
    }
    if (meta.stopped) {
      markStopped(meta.elapsed);
    } else {
      markReasoningDone(meta.elapsed);
    }

    actionsWrap.classList.remove("hidden");
    actionsWrap.querySelector('[data-act="save-doc"]').onclick = () => {
      onSaveDoc?.(currentMarkdown, boundPaper);
    };
    actionsWrap.querySelector('[data-act="mindmap"]').onclick = () => {
      onCreateMindmap?.(currentMarkdown, boundPaper);
    };

    utilRow.classList.remove("hidden");
    utilRow.innerHTML = `
      ${
        boundPaper
          ? `<button type="button" class="util-source-chip" data-open-src="1">
              <span class="pdf-badge-circle">PDF</span>
              <span>1개 출처</span>
            </button>`
          : ""
      }
      <button type="button" class="util-icon-btn" data-u="up" title="도움이 되었어요">${SVG_THUMB_UP}</button>
      <button type="button" class="util-icon-btn" data-u="down" title="아쉬워요">${SVG_THUMB_DOWN}</button>
      <button type="button" class="util-icon-btn" data-u="copy" title="답변 복사">${SVG_COPY}</button>
      <button type="button" class="util-icon-btn" data-u="speak" title="음성으로 읽어주기">${SVG_SPEAKER}</button>
      ${
        onRegenerate
          ? `<button type="button" class="util-icon-btn" data-u="regen" title="답변 다시 생성">${SVG_REGEN}</button>`
          : ""
      }
    `;
    utilRow.querySelector('[data-open-src="1"]')?.addEventListener("click", () => {
      if (boundPaper) onOpenPaper?.(boundPaper.id);
    });
    utilRow.querySelector('[data-u="speak"]')?.addEventListener("click", () => {
      onSpeakText?.(stripMarkupForPlainPrompt(currentMarkdown));
    });
    utilRow.querySelector('[data-u="regen"]')?.addEventListener("click", () => {
      onRegenerate?.(wrap);
    });
    utilRow.querySelector('[data-u="copy"]')?.addEventListener("click", (e) => {
      const btn = e.currentTarget;
      const plain = stripMarkupForPlainPrompt(currentMarkdown);
      const doneCopy = () => {
        btn.classList.add("active-feedback");
        onCopySuccess?.("답변을 클립보드에 복사했습니다.");
        setTimeout(() => btn.classList.remove("active-feedback"), 1200);
      };
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(plain).then(doneCopy).catch(doneCopy);
      } else {
        doneCopy();
      }
    });
    utilRow.querySelector('[data-u="up"]')?.addEventListener("click", (e) => {
      e.currentTarget.classList.toggle("active-feedback");
      utilRow.querySelector('[data-u="down"]')?.classList.remove("active-feedback");
    });
    utilRow.querySelector('[data-u="down"]')?.addEventListener("click", (e) => {
      e.currentTarget.classList.toggle("active-feedback");
      utilRow.querySelector('[data-u="up"]')?.classList.remove("active-feedback");
    });

    if (followups && followups.length > 0) {
      followupWrap.classList.remove("hidden");
      const cardsContainer = followupWrap.querySelector(".followup-cards");
      cardsContainer.innerHTML = "";
      followups.forEach((q) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "followup-card-btn";
        btn.innerHTML = renderFollowupLabelHtml(q);
        btn.addEventListener("click", () => {
          onAskFollowup?.(stripMarkupForPlainPrompt(q));
        });
        cardsContainer.appendChild(btn);
      });
    }
  }

  return {
    element: wrap,
    setReadPaper,
    setReasoningMeta,
    appendThinking,
    markReasoningDone,
    markStopped,
    appendDelta,
    setMarkdown,
    finalize,
  };
}
