import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, shell } from "electron";

import {
  checkAgyAuthStatus,
  collectAiModel,
  getFullEngineStatus,
  logoutAgy,
  startAgyBrowserLogin,
  startAgyManualCodeLogin,
  streamAiModel,
  submitAgyManualAuthCode,
  testGeminiApiKey,
} from "./agy_bridge.mjs";
import { extractPdfStructureNode } from "./pdf_extractor.mjs";
import {
  buildChatQaPrompt,
  buildGeneralResearchQaPrompt,
  buildHeuristicPaperBrief,
  buildInlineSelectionPrompt,
  buildInstantThreadTitle,
  buildMindmapPrompt,
  buildPaperBriefPrompt,
  buildParagraphReadingPrompt,
  buildQuickSummaryPrompt,
  buildSkillPrompt,
  buildStudyKickoffPrompt,
  buildTermExplanationPrompt,
  buildThreadTitlePrompt,
  formatCleanPaperThreadTitle,
  isDefaultThreadTitle,
  sanitizeGeneratedThreadTitle,
} from "./prompts.mjs";
import { ScholinarStore } from "./store.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, "..");

// Enable Linux speech-dispatcher integration for Chromium Web Speech API
app.commandLine.appendSwitch("enable-speech-dispatcher");

if (process.platform === "win32") {
  app.setAppUserModelId("com.scholinar.desktop");
}

// Register custom app:// scheme prior to app ready
protocol.registerSchemesAsPrivileged([
  {
    scheme: "app",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

/** @type {ScholinarStore | null} */
let store = null;
/** @type {BrowserWindow | null} */
let mainWindow = null;
/** @type {string[]} */
let pendingCliPdfPaths = [];
/** @type {import("node:child_process").ChildProcess | null} */
let activeTtsProc = null;
/** @type {Map<string, Promise<void>>} */
const activeBriefJobs = new Map();
/** @type {Map<string, Promise<void>>} */
const activeTitleJobs = new Map();
/**
 * Per-thread background chat generation jobs decoupled from UI view switching.
 * @type {Map<string, {
 *   id: string,
 *   threadId: string,
 *   abortController: AbortController,
 *   deleted: boolean,
 *   userMessageId: string | null,
 *   content: string,
 *   thinking: string,
 *   reasoningDone: boolean,
 *   elapsed: number,
 *   model: string,
 *   thinkLevel: string,
 *   readPaper: any,
 *   startedAt: number,
 * }>}
 */
const activeChatJobs = new Map();

/**
 * @returns {ScholinarStore}
 */
function getStore() {
  if (!store) {
    throw new Error("ScholinarStore is not initialized yet.");
  }
  return store;
}

function resolvePdfJsDiskRoot() {
  const unpacked = path.join(
    process.resourcesPath || "",
    "app.asar.unpacked",
    "node_modules",
    "pdfjs-dist"
  );
  if (fs.existsSync(unpacked)) return unpacked;
  return path.join(APP_ROOT, "node_modules", "pdfjs-dist");
}

function resolveSamplePdfPath() {
  const resSample = path.join(process.resourcesPath || "", "sample", "poil_test.pdf");
  if (fs.existsSync(resSample)) return resSample;
  return path.join(APP_ROOT, "data", "sample", "poil_test.pdf");
}

function resolveWindowIconPath() {
  const iconFile = process.platform === "win32" ? "icon.ico" : "512x512.png";
  const resIcon = path.join(process.resourcesPath || "", "icons", iconFile);
  if (fs.existsSync(resIcon)) return resIcon;
  const devIcon = path.join(APP_ROOT, "build", "icons", iconFile);
  if (fs.existsSync(devIcon)) return devIcon;
  return undefined;
}

/**
 * @param {string[]} argv
 * @returns {string[]}
 */
function extractPdfArgsFromArgv(argv) {
  /** @type {string[]} */
  const out = [];
  for (const arg of argv.slice(app.isPackaged ? 1 : 2)) {
    if (!arg || arg.startsWith("-")) continue;
    const resolved = path.resolve(arg);
    if (resolved.toLowerCase().endsWith(".pdf") && fs.existsSync(resolved)) {
      out.push(resolved);
    }
  }
  return out;
}

// Single-Instance Lock so opening a .pdf from file manager focuses existing window
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  pendingCliPdfPaths.push(...extractPdfArgsFromArgv(process.argv));

  app.on("second-instance", async (_event, commandLine) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
    const newPaths = extractPdfArgsFromArgv(commandLine);
    for (const p of newPaths) {
      try {
        const paper = await ingestPdfFromDiskPath(p);
        mainWindow?.webContents.send("desktop:external-paper-ingested", paper);
      } catch (err) {
        console.error("[Scholinar] Failed to open second-instance PDF:", err);
      }
    }
  });
}

// macOS open-file support
app.on("open-file", async (event, filePath) => {
  event.preventDefault();
  if (filePath.toLowerCase().endsWith(".pdf") && fs.existsSync(filePath)) {
    if (store && mainWindow) {
      const paper = await ingestPdfFromDiskPath(filePath);
      mainWindow.webContents.send("desktop:external-paper-ingested", paper);
    } else {
      pendingCliPdfPaths.push(filePath);
    }
  }
});

const THINK_RANK = { off: 0, low: 1, medium: 2, high: 3, xhigh: 4 };

function maxThinkLevel(a, b) {
  const ra = THINK_RANK[a] ?? 1;
  const rb = THINK_RANK[b] ?? 1;
  return ra >= rb ? a : b;
}

/**
 * Task-aware Think level router:
 * - Instant low-latency for inline explain/translate, terms, mindmaps, paragraph stepping, citations
 * - Medium for quick summaries / study kickoff / complex QA
 * - High for peer review, citation verification, and math dissection
 */
function resolveEffectiveThinkLevel(taskType, requestedThink, settings = {}, userMsg = "") {
  const defaultThink =
    settings.provider === "gemini_api"
      ? settings.api_think_level || "low"
      : settings.think_level || "low";
  const baseThink = requestedThink || defaultThink || "low";

  if (settings.auto_think_routing === false) {
    if (
      ["inline_translate", "inline_explain", "term_explain"].includes(taskType) &&
      settings.fast_inline !== false
    ) {
      return "low";
    }
    return baseThink;
  }

  if (
    [
      "inline_translate",
      "inline_explain",
      "term_explain",
      "mindmap",
      "paper_brief",
      "paragraph_start",
      "paragraph_next",
      "paragraph_prev",
      "paragraph_jump",
      "add_citation",
    ].includes(taskType)
  ) {
    return "low";
  }

  if (["quick_summary", "study_kickoff"].includes(taskType)) {
    return maxThinkLevel(baseThink, "medium");
  }

  if (["peer_review", "citation_verify", "math_explain"].includes(taskType)) {
    return maxThinkLevel(baseThink, "high");
  }

  if (taskType === "qa") {
    const complexRe =
      /수식|증명|유도|비교|왜|한계|충돌|차이|ablation|proof|deriv|eq\.|table|fig/i;
    if (settings.reading_depth === "deep_math" || complexRe.test(String(userMsg || ""))) {
      return maxThinkLevel(baseThink, "medium");
    }
  }

  return baseThink;
}

/**
 * Background 1-pass full-paper reading to cache a persistent Paper Map (paper_brief).
 * Non-blocking: seeds heuristic brief immediately, then upgrades via AI in background.
 */
function schedulePaperBriefIndexing(paperId, { force = false } = {}) {
  if (!paperId || !store) return;
  const db = getStore();
  const settings = db.getSettings();
  if (!force && settings.auto_index_paper === false) return;

  const paper = db.getPaper(paperId, true);
  if (!paper) return;
  if (!force && paper.paper_brief_status === "ready") return;
  if (activeBriefJobs.has(paperId)) return;

  const heuristicBrief = buildHeuristicPaperBrief(paper);
  db.updatePaperBrief(paperId, {
    paper_brief: paper.paper_brief || heuristicBrief,
    paper_brief_status: "indexing",
  });
  mainWindow?.webContents.send("desktop:paper-brief-updated", {
    paper_id: paperId,
    status: "indexing",
  });

  const job = (async () => {
    try {
      const prompt = buildPaperBriefPrompt(paper);
      const raw = await collectAiModel(prompt, {
        settings: db.getSettings(),
        thinkLevel: "low",
      });
      const cleaned = String(raw || "")
        .split("---FOLLOWUPS---")[0]
        .trim();

      if (cleaned.length >= 80) {
        db.updatePaperBrief(paperId, {
          paper_brief: cleaned,
          paper_brief_status: "ready",
        });
        mainWindow?.webContents.send("desktop:paper-brief-updated", {
          paper_id: paperId,
          status: "ready",
          paper_brief: cleaned,
        });
      } else {
        db.updatePaperBrief(paperId, {
          paper_brief: paper.paper_brief || heuristicBrief,
          paper_brief_status: "fallback",
        });
        mainWindow?.webContents.send("desktop:paper-brief-updated", {
          paper_id: paperId,
          status: "fallback",
        });
      }
    } catch (err) {
      console.warn("[Scholinar] Background paper brief indexing fallback:", err?.message || err);
      db.updatePaperBrief(paperId, {
        paper_brief: paper.paper_brief || heuristicBrief,
        paper_brief_status: "fallback",
      });
      mainWindow?.webContents.send("desktop:paper-brief-updated", {
        paper_id: paperId,
        status: "fallback",
      });
    } finally {
      activeBriefJobs.delete(paperId);
    }
  })();

  activeBriefJobs.set(paperId, job);
}

/**
 * Background non-blocking AI Thread Title refinement after turn 1 completes.
 * Never overwrites user-renamed (`title_locked`) threads.
 */
function scheduleThreadTitleGeneration(
  threadId,
  { userMsg = "", assistantBody = "", paper = null, skill = "qa", provider, modelFamily } = {}
) {
  if (!threadId || !store || activeTitleJobs.has(threadId)) return;
  const db = getStore();
  const initialTh = db.getThread(threadId);
  if (!initialTh || initialTh.title_locked) return;

  const job = (async () => {
    try {
      const prompt = buildThreadTitlePrompt({
        userMsg,
        assistantBody,
        paperTitle: paper?.title || paper?.filename || "",
        skill,
      });
      const raw = await collectAiModel(prompt, {
        settings: db.getSettings(),
        provider,
        modelFamily,
        thinkLevel: "low",
      });
      const cleanTitle = sanitizeGeneratedThreadTitle(raw);
      if (!cleanTitle || isDefaultThreadTitle(cleanTitle)) return;

      const latestTh = db.getThread(threadId);
      if (!latestTh || latestTh.title_locked) return;

      const updated = db.updateThread(threadId, {
        title: cleanTitle,
        title_source: "ai",
        touch: false,
      });
      if (updated) {
        mainWindow?.webContents.send("desktop:thread-updated", {
          thread_id: threadId,
          title: updated.title,
          title_source: updated.title_source,
          title_locked: updated.title_locked,
          pinned: updated.pinned,
        });
      }
    } catch (err) {
      console.warn("[Scholinar] Background thread title refinement skipped:", err?.message || err);
    } finally {
      activeTitleJobs.delete(threadId);
    }
  })();

  activeTitleJobs.set(threadId, job);
}

// ---------- PDF Ingestion Helpers ----------

/**
 * @param {Buffer} pdfBuffer
 * @param {string} originalFilename
 * @param {string | null} [threadId]
 */
async function ingestPdfBytes(pdfBuffer, originalFilename, threadId = null) {
  if (!pdfBuffer || pdfBuffer.subarray(0, 4).toString("utf8") !== "%PDF") {
    throw new Error("유효한 PDF 파일만 열 수 있습니다.");
  }

  const db = getStore();
  // Deduplicate identical PDFs by SHA-256 content hash
  const contentHash = crypto.createHash("sha256").update(pdfBuffer).digest("hex");
  const existing = db.findPaperByHash(contentHash);
  if (existing) {
    if (threadId) {
      const th = db.getThread(threadId);
      if (th) {
        const shouldAutoTitle = !th.title_locked && isDefaultThreadTitle(th.title);
        db.updateThread(threadId, {
          ...(shouldAutoTitle
            ? {
                title: formatCleanPaperThreadTitle(existing),
                title_source: "paper",
              }
            : {}),
          active_paper_id: existing.id,
          add_paper_id: existing.id,
        });
      }
    }
    return existing;
  }

  const paperId = crypto.randomUUID();
  let safeName = String(originalFilename || "paper.pdf")
    .replace(/[^\w.\-() \uac00-\ud7a3]+/g, "_")
    .trim();
  if (!safeName) safeName = "paper.pdf";
  if (!safeName.toLowerCase().endsWith(".pdf")) safeName += ".pdf";

  const destPath = path.join(db.papersDir, `${paperId}_${safeName}`);
  fs.writeFileSync(destPath, pdfBuffer);

  const parsed = await extractPdfStructureNode(
    destPath,
    path.basename(safeName, ".pdf"),
    resolvePdfJsDiskRoot()
  );

  let displayFilename = safeName;
  if (
    parsed.title &&
    (safeName === "paper.pdf" ||
      safeName === "arxiv.pdf" ||
      /^\d{4}\.\d{4,5}(?:v\d+)?\.pdf$/i.test(safeName))
  ) {
    const yr = parsed.year ? ` (${parsed.year})` : "";
    const cleanT = parsed.title.replace(/[\\/:*?"<>|]+/g, "").trim();
    displayFilename = `${cleanT}${yr}.pdf`;
  }

  const paper = db.createPaper({
    id: paperId,
    title: parsed.title,
    authors: parsed.authors,
    year: parsed.year,
    filename: displayFilename,
    file_path: destPath,
    content_hash: contentHash,
    page_count: parsed.page_count,
    full_text: parsed.full_text,
    paragraphs: parsed.paragraphs,
    sections: parsed.sections,
  });

  if (threadId) {
    const th = db.getThread(threadId);
    if (th) {
      const shouldAutoTitle = !th.title_locked && isDefaultThreadTitle(th.title);
      db.updateThread(threadId, {
        ...(shouldAutoTitle
          ? {
              title: formatCleanPaperThreadTitle(paper),
              title_source: "paper",
            }
          : {}),
        active_paper_id: paper.id,
        add_paper_id: paper.id,
      });
    }
  }
  schedulePaperBriefIndexing(paper.id);
  return paper;
}

/**
 * @param {string} srcPath
 * @param {string | null} [threadId]
 */
async function ingestPdfFromDiskPath(srcPath, threadId = null) {
  const buf = fs.readFileSync(srcPath);
  return ingestPdfBytes(buf, path.basename(srcPath), threadId);
}

/**
 * @param {string} identifier
 * @param {string | null} [threadId]
 */
async function importPaperFromUrlOrArxiv(identifier, threadId = null) {
  const ident = String(identifier || "").trim();
  const mArxiv = ident.match(
    /(?:arxiv\.org\/(?:abs|pdf)\/|arxiv:\s*)?(\d{4}\.\d{4,5}(?:v\d+)?)/i
  );
  const mDoi = ident.match(/(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?(10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)/i);

  let url = "";
  let filename = "paper.pdf";
  if (mArxiv && (ident.toLowerCase().includes("arxiv") || !ident.startsWith("http"))) {
    const arxivId = mArxiv[1];
    url = `https://arxiv.org/pdf/${arxivId}`;
    filename = `${arxivId}.pdf`;
  } else if (mDoi) {
    const doi = mDoi[1];
    try {
      const crResp = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, {
        headers: { "User-Agent": "Scholinar-Desktop/1.0" },
      });
      if (crResp.ok) {
        const crData = await crResp.json();
        const links = Array.isArray(crData?.message?.link) ? crData.message.link : [];
        const pdfLink = links.find((l) => /pdf/i.test(l["content-type"] || ""));
        if (pdfLink?.URL) {
          url = pdfLink.URL;
        }
      }
    } catch {
      // Fallback to doi.org redirect below
    }
    if (!url) {
      url = `https://doi.org/${doi}`;
    }
    filename = `${doi.replace(/[^\w.-]+/g, "_")}.pdf`;
  } else if (ident.startsWith("http://") || ident.startsWith("https://")) {
    url = ident;
    filename = url.replace(/\/+$/, "").split("/").pop() || "paper.pdf";
    if (!filename.toLowerCase().endsWith(".pdf")) filename += ".pdf";
  } else {
    throw new Error("유효한 PDF URL, arXiv 번호(예: 2609.30404) 또는 DOI를 입력해 주세요.");
  }

  const resp = await fetch(url, {
    headers: { "User-Agent": "Scholinar-Desktop/1.0" },
    redirect: "follow",
  });
  if (!resp.ok) {
    throw new Error(`논문 다운로드 실패 (HTTP ${resp.status})`);
  }
  const ab = await resp.arrayBuffer();
  const buf = Buffer.from(ab);
  if (buf.subarray(0, 4).toString("utf8") !== "%PDF") {
    throw new Error("해당 링크는 PDF 문서가 아닙니다. PDF 직접 링크 또는 arXiv 번호를 입력해 주세요.");
  }
  return ingestPdfBytes(buf, filename, threadId);
}

// ---------- Reading Intent Classifier ----------

function detectReadingIntent(userMsg, requestedSkill, currentPidx) {
  if (requestedSkill && requestedSkill !== "auto") {
    return { skill: requestedSkill, jumpIdx: null };
  }
  const msg = String(userMsg || "").trim();
  const msgLow = msg.toLowerCase();

  const mNum = msg.match(/(\d+)\s*번째\s*문단/);
  if (mNum) {
    return { skill: "paragraph_jump", jumpIdx: Math.max(0, parseInt(mNum[1], 10) - 1) };
  }
  if (
    currentPidx >= 0 &&
    /^(?:다음|다음\s*문단|그\s*다음|계속|계속\s*읽어줘|다음으로|next)\.?!?$/i.test(msgLow)
  ) {
    return { skill: "paragraph_next", jumpIdx: null };
  }
  if (currentPidx > 0 && /^(?:이전|이전\s*문단|prev|뒤로)\.?!?$/i.test(msgLow)) {
    return { skill: "paragraph_prev", jumpIdx: null };
  }
  if (/(?:한\s*문단씩|문단별로|문단\s*단위로|차근차근\s*문단)/.test(msg)) {
    return { skill: "paragraph_start", jumpIdx: null };
  }
  if (/(?:빠르게\s*읽|속독|1분\s*핵심|한눈에\s*요약|전체\s*요약|핵심만\s*정리|논문\s*요약해)/.test(msg)) {
    return { skill: "quick_summary", jumpIdx: null };
  }
  if (/^(?:\/citation-verify|\/인용검증|인용\s*검증)/.test(msgLow)) {
    return { skill: "citation_verify", jumpIdx: null };
  }
  if (/^(?:\/add-citations?|\/인용추가|인용\s*추가|참고문헌\s*생성)/.test(msgLow)) {
    return { skill: "add_citation", jumpIdx: null };
  }
  if (/^(?:\/peer-review|\/원고리뷰|원고\s*리뷰|피어\s*리뷰)/.test(msgLow)) {
    return { skill: "peer_review", jumpIdx: null };
  }
  if (/^(?:\/math-explain|\/수식해부|수식\s*해부|수식\s*해설)/i.test(msgLow)) {
    return { skill: "math_explain", jumpIdx: null };
  }
  if (/^(?:\/study-kickoff|\/독해브리핑|독해\s*브리핑|학습\s*로드맵|공부\s*브리핑)/i.test(msgLow)) {
    return { skill: "study_kickoff", jumpIdx: null };
  }
  return { skill: "qa", jumpIdx: null };
}

// ---------- Custom Protocol Handler (app://scholinar/...) ----------

const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".pfb": "application/octet-stream",
  ".bcmap": "application/octet-stream",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".pdf": "application/pdf",
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function sseEncode(obj) {
  return new TextEncoder().encode(`data: ${JSON.stringify(obj)}\n\n`);
}

/**
 * @param {Request} request
 * @param {URL} url
 */
async function handleApiRequest(request, url) {
  const method = request.method.toUpperCase();
  const pathname = decodeURIComponent(url.pathname);
  const db = getStore();

  try {
    // GET /api/status
    if (method === "GET" && pathname === "/api/status") {
      return jsonResponse(await getFullEngineStatus(db.getSettings()));
    }

    // POST /api/settings
    if (method === "POST" && pathname === "/api/settings") {
      const body = await request.json();
      db.updateSettings(body);
      return jsonResponse(await getFullEngineStatus(db.getSettings()));
    }

    // Antigravity Auth & Gemini Key Test Endpoints
    if (method === "GET" && pathname === "/api/auth/agy/status") {
      const st = db.getSettings();
      return jsonResponse(await checkAgyAuthStatus(st.agy_path || ""));
    }
    if (method === "POST" && pathname === "/api/auth/agy/login-browser") {
      const body = await request.json().catch(() => ({}));
      const st = db.getSettings();
      const res = await startAgyBrowserLogin(body.agy_path ?? st.agy_path ?? "");
      if (res.auth_url) shell.openExternal(res.auth_url);
      return jsonResponse(res);
    }
    if (method === "POST" && pathname === "/api/auth/agy/login-code-start") {
      const body = await request.json().catch(() => ({}));
      const st = db.getSettings();
      return jsonResponse(await startAgyManualCodeLogin(body.agy_path ?? st.agy_path ?? ""));
    }
    if (method === "POST" && pathname === "/api/auth/agy/login-code-submit") {
      const body = await request.json();
      return jsonResponse(await submitAgyManualAuthCode(body.code || ""));
    }
    if (method === "POST" && pathname === "/api/auth/agy/logout") {
      const st = db.getSettings();
      return jsonResponse(await logoutAgy(st.agy_path || ""));
    }
    if (method === "POST" && pathname === "/api/auth/gemini/test") {
      const body = await request.json();
      const key =
        body.api_key !== undefined && body.api_key !== ""
          ? body.api_key
          : db.getSettings().gemini_api_key;
      return jsonResponse(await testGeminiApiKey(key));
    }

    // GET /api/papers
    if (method === "GET" && pathname === "/api/papers") {
      return jsonResponse(db.listPapers());
    }

    // POST /api/papers/upload
    if (method === "POST" && pathname === "/api/papers/upload") {
      const form = await request.formData();
      const file = form.get("file");
      const rawTid = form.get("thread_id");
      const threadId = typeof rawTid === "string" && rawTid ? rawTid : null;
      if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
        return jsonResponse({ detail: "PDF 파일이 없습니다." }, 400);
      }
      const buf = Buffer.from(await file.arrayBuffer());
      const paper = await ingestPdfBytes(buf, file.name || "paper.pdf", threadId);
      return jsonResponse(paper);
    }

    // POST /api/papers/import
    if (method === "POST" && pathname === "/api/papers/import") {
      const body = await request.json();
      const paper = await importPaperFromUrlOrArxiv(body.identifier, body.thread_id || null);
      return jsonResponse(paper);
    }

    // GET /api/papers/:id/pdf (with Byte-Range support for PDF.js)
    const mPdf = pathname.match(/^\/api\/papers\/([^/]+)\/pdf$/);
    if (method === "GET" && mPdf) {
      const paper = db.getPaper(mPdf[1], false);
      if (!paper || !fs.existsSync(paper.file_path)) {
        return jsonResponse({ detail: "PDF 파일을 찾을 수 없습니다." }, 404);
      }
      const stat = fs.statSync(paper.file_path);
      const total = stat.size;
      const rangeHdr = request.headers.get("range");
      if (rangeHdr) {
        const mR = rangeHdr.match(/bytes=(\d*)-(\d*)/);
        if (mR) {
          const start = mR[1] ? parseInt(mR[1], 10) : 0;
          const end = mR[2] ? Math.min(total - 1, parseInt(mR[2], 10)) : total - 1;
          const chunkLen = end - start + 1;
          const buf = Buffer.alloc(chunkLen);
          const fd = fs.openSync(paper.file_path, "r");
          fs.readSync(fd, buf, 0, chunkLen, start);
          fs.closeSync(fd);
          return new Response(buf, {
            status: 206,
            headers: {
              "Content-Type": "application/pdf",
              "Accept-Ranges": "bytes",
              "Content-Range": `bytes ${start}-${end}/${total}`,
              "Content-Length": String(chunkLen),
            },
          });
        }
      }
      const fullBuf = fs.readFileSync(paper.file_path);
      return new Response(fullBuf, {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Accept-Ranges": "bytes",
          "Content-Length": String(total),
        },
      });
    }

    // GET / POST /api/papers/:id/annotations
    const mAnnList = pathname.match(/^\/api\/papers\/([^/]+)\/annotations$/);
    if (mAnnList) {
      const pid = mAnnList[1];
      if (method === "GET") {
        return jsonResponse(db.listAnnotations(pid));
      }
      if (method === "POST") {
        const body = await request.json();
        return jsonResponse(db.addAnnotation({ paper_id: pid, ...body }));
      }
    }

    // PATCH / DELETE /api/annotations/:id
    const mAnnOne = pathname.match(/^\/api\/annotations\/([^/]+)$/);
    if (mAnnOne) {
      if (method === "PATCH") {
        const body = await request.json();
        const updated = db.updateAnnotation(mAnnOne[1], body);
        return updated ? jsonResponse(updated) : jsonResponse({ detail: "Not found" }, 404);
      }
      if (method === "DELETE") {
        db.deleteAnnotation(mAnnOne[1]);
        return jsonResponse({ ok: true });
      }
    }

    // GET /api/papers/:id/brief
    const mPaperBrief = pathname.match(/^\/api\/papers\/([^/]+)\/brief$/);
    if (method === "GET" && mPaperBrief) {
      const p = db.getPaper(mPaperBrief[1], true);
      if (!p) return jsonResponse({ detail: "논문을 찾을 수 없습니다." }, 404);
      const briefText = p.paper_brief || buildHeuristicPaperBrief(p);
      return jsonResponse({
        paper_id: p.id,
        status: p.paper_brief_status || (p.paper_brief ? "ready" : "idle"),
        paper_brief: briefText,
      });
    }

    // POST /api/papers/:id/reindex-brief
    const mPaperReindex = pathname.match(/^\/api\/papers\/([^/]+)\/reindex-brief$/);
    if (method === "POST" && mPaperReindex) {
      const p = db.getPaper(mPaperReindex[1], false);
      if (!p) return jsonResponse({ detail: "논문을 찾을 수 없습니다." }, 404);
      schedulePaperBriefIndexing(p.id, { force: true });
      return jsonResponse({ ok: true, status: "indexing" });
    }

    // GET / DELETE /api/papers/:id
    const mPaperOne = pathname.match(/^\/api\/papers\/([^/]+)$/);
    if (mPaperOne) {
      if (method === "GET") {
        const p = db.getPaper(mPaperOne[1], true);
        if (!p) return jsonResponse({ detail: "논문을 찾을 수 없습니다." }, 404);
        delete p.full_text;
        return jsonResponse(p);
      }
      if (method === "DELETE") {
        db.deletePaper(mPaperOne[1]);
        return jsonResponse({ ok: true });
      }
    }

    // GET / POST /api/threads
    if (pathname === "/api/threads") {
      if (method === "GET") {
        const list = db.listThreads().map((th) => ({
          ...th,
          is_streaming: activeChatJobs.has(th.id),
        }));
        return jsonResponse(list);
      }
      if (method === "POST") {
        const body = await request.json().catch(() => ({}));
        return jsonResponse(
          db.createThread(body.title || "새 스레드", body.active_paper_id || null, {
            paper_ids: Array.isArray(body.paper_ids) ? body.paper_ids : [],
            title_locked: Boolean(body.title_locked),
            title_source: body.title_source || "default",
            pinned: Boolean(body.pinned),
          })
        );
      }
    }

    // POST /api/threads/:id/artifacts/document
    const mArtDoc = pathname.match(/^\/api\/threads\/([^/]+)\/artifacts\/document$/);
    if (method === "POST" && mArtDoc) {
      const body = await request.json();
      return jsonResponse(
        db.addArtifact({
          thread_id: mArtDoc[1],
          kind: "document",
          title: body.title,
          content: body.content,
          paper_id: body.paper_id || null,
        })
      );
    }

    // POST /api/threads/:id/artifacts/mindmap
    const mArtMm = pathname.match(/^\/api\/threads\/([^/]+)\/artifacts\/mindmap$/);
    if (method === "POST" && mArtMm) {
      const body = await request.json();
      const paper = body.paper_id ? db.getPaper(body.paper_id, true) : null;
      const prompt = buildMindmapPrompt(paper, body.source_markdown || "");
      const raw = await collectAiModel(prompt, {
        settings: db.getSettings(),
        provider: body.provider,
        modelFamily: body.model_family || body.model,
        thinkLevel: body.think_level || "low",
      });
      let cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
      const mJ = cleaned.match(/\{[\s\S]*\}/);
      if (mJ) cleaned = mJ[0];

      let parsedTree;
      try {
        parsedTree = JSON.parse(cleaned);
      } catch {
        parsedTree = {
          label: (paper?.title || body.title || "논문 핵심").slice(0, 28),
          children: [
            {
              label: "핵심 요약",
              children: (body.source_markdown || "")
                .split(/\r?\n/)
                .filter((l) => l.trim())
                .slice(0, 4)
                .map((l) => ({ label: l.slice(0, 38) })),
            },
          ],
        };
      }
      return jsonResponse(
        db.addArtifact({
          thread_id: mArtMm[1],
          kind: "mindmap",
          title: body.title || "마인드맵",
          content: JSON.stringify(parsedTree),
          paper_id: body.paper_id || null,
        })
      );
    }

    // DELETE /api/artifacts/:id
    const mArtDel = pathname.match(/^\/api\/artifacts\/([^/]+)$/);
    if (method === "DELETE" && mArtDel) {
      db.deleteArtifact(mArtDel[1]);
      return jsonResponse({ ok: true });
    }

    // POST /api/threads/:id/chat/stop
    const mChatStop = pathname.match(/^\/api\/threads\/([^/]+)\/chat\/stop$/);
    if (method === "POST" && mChatStop) {
      const threadId = mChatStop[1];
      const runningJob = activeChatJobs.get(threadId);
      if (runningJob) {
        runningJob.abortController.abort();
        return jsonResponse({ ok: true, stopped: true });
      }
      return jsonResponse({ ok: true, stopped: false });
    }

    // POST /api/threads/:id/chat/stream (SSE)
    const mChatStream = pathname.match(/^\/api\/threads\/([^/]+)\/chat\/stream$/);
    if (method === "POST" && mChatStream) {
      const threadId = mChatStream[1];
      const req = await request.json();
      const th = db.getThread(threadId);
      if (!th) return jsonResponse({ detail: "스레드를 찾을 수 없습니다." }, 404);
      if (activeChatJobs.has(threadId)) {
        return jsonResponse(
          { detail: "이 스레드에서 이미 답변을 생성하고 있습니다." },
          409
        );
      }

      const job = {
        id: crypto.randomUUID(),
        threadId,
        abortController: new AbortController(),
        deleted: false,
        userMessageId: null,
        content: "",
        thinking: "",
        reasoningDone: false,
        elapsed: 0,
        model: "",
        thinkLevel: "",
        readPaper: null,
        startedAt: Date.now(),
      };
      activeChatJobs.set(threadId, job);

      let priorUserMsgCount = 0;
      let paperId = null;
      let paper = null;
      let userRecord = null;
      let curPidx = -1;
      let intent = "qa";
      let jumpIdx = null;
      let instantUpdatedTitle = null;

      try {
        priorUserMsgCount = (th.messages || []).filter((m) => m.role === "user").length;
        paperId = req.paper_id || th.active_paper_id;
        paper = paperId ? db.getPaper(paperId, true) : null;

        if (paperId && paperId !== th.active_paper_id) {
          db.updateThread(threadId, { active_paper_id: paperId, add_paper_id: paperId });
        }

        if (!paper) {
          const mLink = String(req.message || "").match(
            /(https?:\/\/\S+\.pdf|https?:\/\/arxiv\.org\/(?:abs|pdf)\/\d{4}\.\d{4,5}(?:v\d+)?|\barXiv:\s*\d{4}\.\d{4,5}(?:v\d+)?|https?:\/\/(?:dx\.)?doi\.org\/\S+|\bdoi:\s*10\.\d{4,9}\/\S+|\b10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+)/i
          );
          if (mLink) {
            try {
              const imported = await importPaperFromUrlOrArxiv(mLink[1], threadId);
              paperId = imported.id;
              paper = db.getPaper(paperId, true);
            } catch {}
          }
        }

        if (job.deleted || !db.getThread(threadId)) {
          activeChatJobs.delete(threadId);
          return jsonResponse({ detail: "스레드가 삭제되었습니다." }, 404);
        }

        /** @type {Record<string, any>} */
        const userMeta = {};
        if (paper) {
          userMeta.attached_paper = {
            id: paper.id,
            title: paper.title,
            filename: paper.filename,
          };
        }
        if (req.quoted_selection) {
          userMeta.quoted_selection = req.quoted_selection;
          userMeta.quoted_page = req.quoted_page;
        }

        userRecord = db.addMessage({
          thread_id: threadId,
          role: "user",
          content: req.message,
          paper_id: paperId,
          meta: userMeta,
        });
        job.userMessageId = userRecord.id;

        curPidx = Number(th.current_paragraph_idx ?? -1);
        const detected = detectReadingIntent(req.message, req.skill, curPidx);
        intent = detected.skill;
        jumpIdx = detected.jumpIdx;

        // Stage 1: Instant heuristic title update on first turn (unless user locked title)
        const freshBeforeStream = db.getThread(threadId);
        if (
          freshBeforeStream &&
          !freshBeforeStream.title_locked &&
          (isDefaultThreadTitle(freshBeforeStream.title) ||
            (priorUserMsgCount === 0 && freshBeforeStream.title_source === "paper"))
        ) {
          const candidateTitle = buildInstantThreadTitle({
            message: req.message,
            skill: intent,
            paper,
          });
          if (candidateTitle && !isDefaultThreadTitle(candidateTitle)) {
            const patched = db.updateThread(threadId, {
              title: candidateTitle,
              title_source: "heuristic",
              touch: false,
            });
            instantUpdatedTitle = patched?.title || candidateTitle;
          }
        }
      } catch (prepErr) {
        if (activeChatJobs.get(threadId) === job) {
          activeChatJobs.delete(threadId);
        }
        throw prepErr;
      }

      const stream = new ReadableStream({
        async start(controller) {
          let clientClosed = false;
          const safeEnqueue = (payload) => {
            if (clientClosed) return;
            try {
              controller.enqueue(sseEncode(payload));
            } catch {
              clientClosed = true;
            }
          };
          const safeClose = () => {
            if (clientClosed) return;
            clientClosed = true;
            try {
              controller.close();
            } catch {}
          };

          try {
            safeEnqueue({ type: "user_saved", message: userRecord });
            if (instantUpdatedTitle) {
              safeEnqueue({
                type: "thread_updated",
                thread: {
                  id: threadId,
                  title: instantUpdatedTitle,
                  title_source: "heuristic",
                },
              });
            }

            const paperRequiredSkills = new Set([
              "paragraph_start",
              "paragraph_next",
              "paragraph_prev",
              "paragraph_jump",
              "citation_verify",
              "add_citation",
              "peer_review",
              "study_kickoff",
              "quick_summary",
            ]);

            if (!paper && paperRequiredSkills.has(intent)) {
              const guideText =
                "해당 독해 스킬을 실행하려면 먼저 분석할 **논문 PDF를 첨부(`Ctrl+O`)**하거나 **도서관 연결**에서 논문을 선택해 주세요. arXiv 번호(예: `arXiv:2609.30404`)·DOI·PDF 링크를 입력창에 바로 보내도 자동으로 원문을 불러와 분석합니다.";
              const fups = [
                "모방 학습에서 [[동적 시스템(Dynamical Systems)]] 기반 정책의 수렴 안정성 원리를 설명해줘",
                "트랜스포머 어텐션의 [[선형 복잡도 치환]] 기법들의 트레이드오프를 비교해줘",
              ];
              const saved = db.addMessage({
                thread_id: threadId,
                role: "assistant",
                content: guideText,
                followups: fups,
                meta: { elapsed: 0.1, intent },
              });
              safeEnqueue({ type: "reasoning_done", elapsed: 0.1 });
              safeEnqueue({ type: "delta", text: guideText });
              safeEnqueue({ type: "done", message: saved });
              safeClose();
              return;
            }

            const paragraphs = paper?.paragraphs || [];

            /** @type {Record<string, any>} */
            const assistantMeta = {
              intent,
              ...(paper
                ? {
                    read_paper: {
                      id: paper.id,
                      title: paper.title,
                      filename: paper.filename,
                    },
                  }
                : {}),
            };

            if (assistantMeta.read_paper) {
              job.readPaper = assistantMeta.read_paper;
              safeEnqueue({ type: "paper_read", paper: assistantMeta.read_paper });
            }

            const curSettings = db.getSettings();
            if (paper && paper.paper_brief_status === "idle") {
              schedulePaperBriefIndexing(paper.id);
            }
            const effectiveThink = resolveEffectiveThinkLevel(
              intent,
              req.think_level || req.effort,
              curSettings,
              req.message
            );
            assistantMeta.effective_think = effectiveThink;
            assistantMeta.effective_model =
              req.model_family ||
              req.model ||
              (curSettings.provider === "gemini_api"
                ? curSettings.api_model
                : curSettings.model_family);
            job.model = assistantMeta.effective_model;
            job.thinkLevel = effectiveThink;

            let prompt = "";
            if (!paper) {
              prompt = buildGeneralResearchQaPrompt(
                th.messages || [],
                req.message,
                curSettings
              );
            } else if (
              ["paragraph_start", "paragraph_next", "paragraph_prev", "paragraph_jump"].includes(
                intent
              ) &&
              paragraphs.length > 0
            ) {
              let targetIdx = 0;
              if (intent === "paragraph_start") targetIdx = 0;
              else if (intent === "paragraph_next")
                targetIdx = Math.min(paragraphs.length - 1, curPidx + 1);
              else if (intent === "paragraph_prev") targetIdx = Math.max(0, curPidx - 1);
              else targetIdx = Math.min(paragraphs.length - 1, Math.max(0, jumpIdx || 0));

              db.updateThread(threadId, { current_paragraph_idx: targetIdx });
              const targetPara = paragraphs[targetIdx];
              assistantMeta.paragraph_index = targetIdx;
              assistantMeta.paragraph_total = paragraphs.length;
              assistantMeta.paragraph_page = targetPara.page || 1;
              assistantMeta.paragraph_bboxes = targetPara.bboxes || [];

              let prevContext = "";
              if (targetIdx > 0) {
                prevContext = (paragraphs[targetIdx - 1]?.text || "").slice(0, 500);
                const prevAssistant = [...(th.messages || [])]
                  .reverse()
                  .find(
                    (m) =>
                      m.role === "assistant" &&
                      Number(m.meta?.paragraph_index) === targetIdx - 1
                  );
                if (prevAssistant?.content) {
                  prevContext += `\n[직전 해설 요약]: ${prevAssistant.content.slice(0, 350)}`;
                }
              }

              safeEnqueue({
                type: "focus_paragraph",
                paper_id: paper.id,
                paragraph: targetPara,
                total: paragraphs.length,
              });
              prompt = buildParagraphReadingPrompt(
                paper,
                targetPara,
                paragraphs.length,
                curSettings,
                prevContext
              );
            } else if (intent === "quick_summary") {
              prompt = buildQuickSummaryPrompt(paper, req.message, curSettings);
            } else if (intent === "study_kickoff") {
              prompt = buildStudyKickoffPrompt(paper, req.message, curSettings);
            } else if (
              ["citation_verify", "add_citation", "peer_review", "math_explain"].includes(intent)
            ) {
              prompt = buildSkillPrompt(intent, paper, req.message, curSettings);
            } else {
              prompt = buildChatQaPrompt(
                paper,
                th.messages || [],
                req.message,
                req.quoted_selection || "",
                curSettings,
                req.quoted_page || null
              );
            }

            let finalBody = "";
            let finalFollowups = [];
            let thinkingAcc = "";

            for await (const ev of streamAiModel(prompt, {
              settings: curSettings,
              provider: req.provider,
              modelFamily: req.model_family || req.model,
              thinkLevel: effectiveThink,
              signal: job.abortController.signal,
            })) {
              if (ev.type === "reasoning_start") {
                if (ev.model) job.model = ev.model;
                if (ev.think_level) job.thinkLevel = ev.think_level;
                safeEnqueue(ev);
              } else if (ev.type === "thinking_delta") {
                thinkingAcc += ev.text;
                job.thinking = thinkingAcc;
                safeEnqueue(ev);
              } else if (ev.type === "reasoning_done") {
                job.reasoningDone = true;
                job.elapsed = ev.elapsed || 0;
                safeEnqueue(ev);
              } else if (ev.type === "delta") {
                job.reasoningDone = true;
                job.content += ev.text;
                safeEnqueue(ev);
              } else if (ev.type === "aborted") {
                const partial = String(ev.partial_body || job.content || "").trim();
                let savedPartial = null;
                if (!job.deleted && db.getThread(threadId) && partial.length > 0) {
                  /** @type {Set<number>} */
                  const partialCites = new Set();
                  if (paper) {
                    for (const m of partial.matchAll(/\[(\d{1,3})\]/g)) {
                      const pNum = parseInt(m[1], 10);
                      if (pNum >= 1 && pNum <= Math.max(1, paper.page_count || 999)) {
                        partialCites.add(pNum);
                      }
                    }
                  }
                  savedPartial = db.addMessage({
                    thread_id: threadId,
                    role: "assistant",
                    content: partial,
                    thinking: thinkingAcc,
                    paper_id: paper?.id || null,
                    citations: [...partialCites].sort((a, b) => a - b),
                    followups: [],
                    meta: {
                      ...assistantMeta,
                      stopped: true,
                      elapsed: ev.elapsed || 0,
                      thinking_tokens: ev.thinking_tokens || 0,
                    },
                  });
                }
                safeEnqueue({ type: "aborted", message: savedPartial });
                safeClose();
                return;
              } else if (ev.type === "error") {
                safeEnqueue(ev);
                safeClose();
                return;
              } else if (ev.type === "done") {
                finalBody = ev.body;
                finalFollowups = ev.followups;
                assistantMeta.elapsed = ev.elapsed;
                assistantMeta.thinking_tokens = ev.thinking_tokens || 0;
              }
            }

            if (job.deleted || !db.getThread(threadId)) {
              safeClose();
              return;
            }

            /** @type {Set<number>} */
            const citeSet = new Set();
            if (paper) {
              for (const m of finalBody.matchAll(/\[(\d{1,3})\]/g)) {
                const pNum = parseInt(m[1], 10);
                if (pNum >= 1 && pNum <= Math.max(1, paper.page_count || 999)) {
                  citeSet.add(pNum);
                }
              }
            }

            const savedMsg = db.addMessage({
              thread_id: threadId,
              role: "assistant",
              content: finalBody,
              thinking: thinkingAcc,
              paper_id: paper?.id || null,
              citations: [...citeSet].sort((a, b) => a - b),
              followups: finalFollowups,
              meta: assistantMeta,
            });
            safeEnqueue({ type: "done", message: savedMsg });
            safeClose();

            if (priorUserMsgCount === 0 && finalBody.trim().length >= 40) {
              scheduleThreadTitleGeneration(threadId, {
                userMsg: req.message,
                assistantBody: finalBody,
                paper,
                skill: intent,
                provider: req.provider,
                modelFamily: req.model_family || req.model,
              });
            }
          } catch (err) {
            safeEnqueue({ type: "error", message: err.message });
            safeClose();
          } finally {
            if (activeChatJobs.get(threadId) === job) {
              activeChatJobs.delete(threadId);
            }
            if (!job.deleted) {
              mainWindow?.webContents.send("desktop:thread-updated", {
                thread_id: threadId,
                stream_finished: true,
              });
            }
          }
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        },
      });
    }

    // POST /api/inline/stream (SSE)
    if (method === "POST" && pathname === "/api/inline/stream") {
      const req = await request.json();
      const curSettings = db.getSettings();
      const paper = req.paper_id ? db.getPaper(req.paper_id, true) : null;
      const mode = req.mode || "explain";
      const prompt = buildInlineSelectionPrompt(
        mode,
        req.selected_text || "",
        req.page_number || 1,
        paper,
        curSettings
      );
      const fastThink = resolveEffectiveThinkLevel(
        mode === "translate" ? "inline_translate" : "inline_explain",
        req.think_level || req.effort,
        curSettings
      );
      const stream = new ReadableStream({
        async start(controller) {
          try {
            for await (const ev of streamAiModel(prompt, {
              settings: curSettings,
              provider: req.provider,
              modelFamily: req.model_family || req.model,
              thinkLevel: fastThink,
              signal: request.signal,
            })) {
              if (ev.type === "aborted") break;
              controller.enqueue(sseEncode(ev));
            }
          } catch {}
          try {
            controller.close();
          } catch {}
        },
      });
      return new Response(stream, {
        headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" },
      });
    }

    // POST /api/term/stream (SSE)
    if (method === "POST" && pathname === "/api/term/stream") {
      const req = await request.json();
      const curSettings = db.getSettings();
      const paper = req.paper_id ? db.getPaper(req.paper_id, true) : null;
      const prompt = buildTermExplanationPrompt(req.term || "", paper);
      const fastThink = resolveEffectiveThinkLevel(
        "term_explain",
        req.think_level || req.effort,
        curSettings
      );
      const stream = new ReadableStream({
        async start(controller) {
          try {
            for await (const ev of streamAiModel(prompt, {
              settings: curSettings,
              provider: req.provider,
              modelFamily: req.model_family || req.model,
              thinkLevel: fastThink,
              signal: request.signal,
            })) {
              if (ev.type === "aborted") break;
              controller.enqueue(sseEncode(ev));
            }
          } catch {}
          try {
            controller.close();
          } catch {}
        },
      });
      return new Response(stream, {
        headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" },
      });
    }

    // GET / PATCH / DELETE /api/threads/:id
    const mThreadOne = pathname.match(/^\/api\/threads\/([^/]+)$/);
    if (mThreadOne) {
      const tid = mThreadOne[1];
      if (method === "GET") {
        const th = db.getThread(tid);
        if (!th) return jsonResponse({ detail: "Not found" }, 404);
        const runningJob = activeChatJobs.get(tid);
        return jsonResponse({
          ...th,
          is_streaming: Boolean(runningJob),
          active_stream: runningJob
            ? {
                user_message_id: runningJob.userMessageId,
                content: runningJob.content,
                thinking: runningJob.thinking,
                reasoning_done: runningJob.reasoningDone,
                elapsed: runningJob.elapsed,
                model: runningJob.model,
                think_level: runningJob.thinkLevel,
                read_paper: runningJob.readPaper,
                started_at: runningJob.startedAt,
              }
            : null,
        });
      }
      if (method === "PATCH") {
        const body = await request.json();
        const th = db.updateThread(tid, body);
        return th ? jsonResponse(th) : jsonResponse({ detail: "Not found" }, 404);
      }
      if (method === "DELETE") {
        const runningJob = activeChatJobs.get(tid);
        if (runningJob) {
          runningJob.deleted = true;
          runningJob.abortController.abort();
          activeChatJobs.delete(tid);
        }
        db.deleteThread(tid);
        return jsonResponse({ ok: true });
      }
    }

    return jsonResponse({ detail: `Unknown endpoint ${pathname}` }, 404);
  } catch (err) {
    return jsonResponse({ detail: err.message || String(err) }, 400);
  }
}

function resolveStaticAssetPath(pathname) {
  let rel = pathname === "/" ? "/index.html" : pathname;
  if (rel.startsWith("/vendor/pdfjs/")) {
    return path.join(resolvePdfJsDiskRoot(), rel.slice("/vendor/pdfjs/".length));
  }
  if (rel.startsWith("/vendor/marked/")) {
    return path.join(APP_ROOT, "node_modules", "marked", rel.slice("/vendor/marked/".length));
  }
  if (rel.startsWith("/vendor/dompurify/")) {
    return path.join(
      APP_ROOT,
      "node_modules",
      "dompurify",
      rel.slice("/vendor/dompurify/".length)
    );
  }
  if (rel.startsWith("/vendor/katex/")) {
    return path.join(APP_ROOT, "node_modules", "katex", "dist", rel.slice("/vendor/katex/".length));
  }
  if (rel.startsWith("/vendor/pretendard/")) {
    return path.join(
      APP_ROOT,
      "node_modules",
      "pretendard",
      "dist",
      "web",
      "variable",
      "woff2",
      rel.slice("/vendor/pretendard/".length)
    );
  }
  return path.join(APP_ROOT, "frontend", rel);
}

// ---------- Desktop IPC Handlers ----------

function registerIpcHandlers() {
  ipcMain.handle("desktop:pick-and-ingest-pdfs", async (_event, args = {}) => {
    const { threadId } = /** @type {any} */ (args);
    /** @type {import("electron").OpenDialogOptions} */
    const openOpts = {
      title: "읽을 논문 PDF 선택",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "PDF 학술 논문", extensions: ["pdf"] }],
    };
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, openOpts)
      : await dialog.showOpenDialog(openOpts);
    if (res.canceled || !res.filePaths.length) return [];
    /** @type {any[]} */
    const papers = [];
    for (const fp of res.filePaths) {
      const p = await ingestPdfFromDiskPath(fp, threadId || null);
      papers.push(p);
    }
    return papers;
  });

  ipcMain.handle("desktop:ingest-paths", async (_event, args = {}) => {
    const { filePaths, threadId } = /** @type {any} */ (args);
    /** @type {any[]} */
    const papers = [];
    for (const fp of filePaths || []) {
      if (fp && fp.toLowerCase().endsWith(".pdf") && fs.existsSync(fp)) {
        const p = await ingestPdfFromDiskPath(fp, threadId || null);
        papers.push(p);
      }
    }
    return papers;
  });

  ipcMain.handle("desktop:save-artifact", async (_event, args = {}) => {
    const { defaultFilename, content } = /** @type {any} */ (args);
    const ext = path.extname(defaultFilename || "").replace(".", "") || "md";
    /** @type {import("electron").SaveDialogOptions} */
    const saveOpts = {
      title: "결과물 저장",
      defaultPath: defaultFilename || "scholinar-note.md",
      filters: [
        ext === "svg"
          ? { name: "SVG 마인드맵", extensions: ["svg"] }
          : { name: "Markdown 문서", extensions: ["md", "txt"] },
      ],
    };
    const res = mainWindow
      ? await dialog.showSaveDialog(mainWindow, saveOpts)
      : await dialog.showSaveDialog(saveOpts);
    if (res.canceled || !res.filePath) return { saved: false };
    fs.writeFileSync(res.filePath, content || "", "utf8");
    return { saved: true, filePath: res.filePath };
  });

  ipcMain.handle("desktop:open-external-url", async (_event, args = {}) => {
    const { url } = /** @type {any} */ (args);
    if (url && (url.startsWith("http://") || url.startsWith("https://"))) {
      await shell.openExternal(url);
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle("desktop:tts-speak", async (_event, args = {}) => {
    const { text, isKorean } = /** @type {any} */ (args);
    stopActiveSystemTts();
    try {
      const snippet = String(text || "").slice(0, 1500);
      /** @type {import("node:child_process").ChildProcess} */
      let proc;
      if (process.platform === "win32") {
        const escaped = snippet.replace(/'/g, "''");
        proc = spawn(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Speak('${escaped}')`,
          ],
          { stdio: "ignore", windowsHide: true }
        );
      } else {
        proc = spawn("spd-say", ["-w", "-l", isKorean ? "ko" : "en", snippet], {
          stdio: "ignore",
        });
      }
      activeTtsProc = proc;
      proc.on("exit", () => {
        if (activeTtsProc === proc) {
          activeTtsProc = null;
        }
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle("desktop:tts-stop", async () => {
    stopActiveSystemTts();
    return { ok: true };
  });
}

function stopActiveSystemTts() {
  if (activeTtsProc) {
    try {
      activeTtsProc.kill("SIGTERM");
    } catch {}
    activeTtsProc = null;
  }
  if (process.platform === "linux") {
    try {
      spawn("spd-say", ["-C"], { stdio: "ignore" });
    } catch {}
  }
}

// ---------- Native Application Menu ----------

function buildDesktopMenu() {
  /** @type {import("electron").MenuItemConstructorOptions[]} */
  const template = [
    {
      label: "파일(F)",
      submenu: [
        {
          label: "논문 PDF 열기...",
          accelerator: "CmdOrCtrl+O",
          click: () => mainWindow?.webContents.send("desktop:menu-action", { action: "open-pdf" }),
        },
        {
          label: "arXiv 번호 / URL로 불러오기...",
          accelerator: "CmdOrCtrl+U",
          click: () =>
            mainWindow?.webContents.send("desktop:menu-action", { action: "import-url" }),
        },
        {
          label: "새 읽기 스레드",
          accelerator: "CmdOrCtrl+N",
          click: () =>
            mainWindow?.webContents.send("desktop:menu-action", { action: "new-thread" }),
        },
        { type: "separator" },
        {
          label: "논문 도서관 열기",
          accelerator: "CmdOrCtrl+Shift+L",
          click: () =>
            mainWindow?.webContents.send("desktop:menu-action", { action: "open-library" }),
        },
        {
          label: "AI 로그인 · 인증키 및 모델 설정...",
          accelerator: "CmdOrCtrl+,",
          click: () =>
            mainWindow?.webContents.send("desktop:menu-action", { action: "open-settings" }),
        },
        { type: "separator" },
        { label: "종료", accelerator: "CmdOrCtrl+Q", role: "quit" },
      ],
    },
    {
      label: "독해(R)",
      submenu: [
        {
          label: "⚡ 1분 핵심 읽기",
          accelerator: "CmdOrCtrl+1",
          click: () =>
            mainWindow?.webContents.send("desktop:menu-action", { action: "quick-summary" }),
        },
        {
          label: "📖 한 문단씩 읽혀줘",
          accelerator: "CmdOrCtrl+2",
          click: () =>
            mainWindow?.webContents.send("desktop:menu-action", { action: "paragraph-start" }),
        },
        {
          label: "→ 다음 문단 읽기",
          accelerator: "CmdOrCtrl+Right",
          click: () =>
            mainWindow?.webContents.send("desktop:menu-action", { action: "paragraph-next" }),
        },
      ],
    },
    {
      label: "편집(E)",
      submenu: [
        { label: "실행 취소", role: "undo" },
        { label: "다시 실행", role: "redo" },
        { type: "separator" },
        { label: "잘라내기", role: "cut" },
        { label: "복사", role: "copy" },
        { label: "붙여넣기", role: "paste" },
        { label: "모두 선택", role: "selectAll" },
      ],
    },
    {
      label: "보기(V)",
      submenu: [
        { label: "새로고침", role: "reload" },
        { label: "화면 확대", role: "zoomIn" },
        { label: "화면 축소", role: "zoomOut" },
        { label: "기본 크기", role: "resetZoom" },
        { type: "separator" },
        { label: "전체 화면", role: "togglefullscreen" },
        { label: "개발자 도구", role: "toggleDevTools" },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- Window Creation & Startup ----------

async function createMainWindow() {
  const win = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 920,
    minHeight: 620,
    title: "Scholinar — AI 논문 독해 프로그램",
    backgroundColor: "#ffffff",
    icon: resolveWindowIconPath(),
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  mainWindow = win;
  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  // Open external http/https links (e.g. project pages inside PDF annotations) in default system browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://") || url.startsWith("https://")) {
      shell.openExternal(url);
      return { action: "deny" };
    }
    return { action: "allow" };
  });

  await win.loadURL("app://scholinar/index.html");

  if (pendingCliPdfPaths.length > 0) {
    const toOpen = [...pendingCliPdfPaths];
    pendingCliPdfPaths = [];
    for (const fp of toOpen) {
      try {
        const paper = await ingestPdfFromDiskPath(fp);
        win.webContents.send("desktop:external-paper-ingested", paper);
      } catch (err) {
        console.error("[Scholinar] CLI PDF open error:", err);
      }
    }
  }
}

app.whenReady().then(async () => {
  const db = new ScholinarStore(app.getPath("userData"));
  store = db;

  // Seed POIL sample paper on first launch if library is empty
  if (db.listPapers().length === 0) {
    const samplePdf = resolveSamplePdfPath();
    if (fs.existsSync(samplePdf)) {
      try {
        await ingestPdfBytes(
          fs.readFileSync(samplePdf),
          "POIL: Point-based One-Shot Imitation Learning with Stable Dynamical Systems (2026).pdf"
        );
      } catch (err) {
        console.warn("[Scholinar] Sample PDF seed skipped:", err);
      }
    }
  }

  protocol.handle("app", async (request) => {
    const url = new URL(request.url);
    const pathname = decodeURIComponent(url.pathname);

    if (pathname.startsWith("/api/")) {
      return handleApiRequest(request, url);
    }

    const filePath = resolveStaticAssetPath(pathname);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      return new Response("Not Found", { status: 404 });
    }
    const ext = path.extname(filePath).toLowerCase();
    const mime = MIME_MAP[ext] || "application/octet-stream";
    const buf = fs.readFileSync(filePath);
    return new Response(buf, {
      status: 200,
      headers: { "Content-Type": mime },
    });
  });

  registerIpcHandlers();
  buildDesktopMenu();
  await createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("before-quit", () => {
  stopActiveSystemTts();
  for (const job of activeChatJobs.values()) {
    try {
      job.abortController.abort();
    } catch {}
  }
  activeChatJobs.clear();
});

app.on("window-all-closed", () => {
  stopActiveSystemTts();
  if (process.platform !== "darwin") {
    app.quit();
  }
});
