import {
  createAssistantMessageShell,
  createUserMessageElement,
  renderAcademicMarkdown,
  renderFollowupLabelHtml,
  stripMarkupForPlainPrompt,
} from "./chat_ui.js";
import { renderMindmapSvg } from "./mindmap.js";
import { ScholinarPdfReader } from "./pdf_reader.js";

/** @type {Record<string, any>} */
const state = {
  engineStatus: null,
  provider: "agy",
  modelFamily: "gemini-4-neon",
  thinkLevel: "low",
  agyModels: [],
  apiModels: [],
  thinkLabels: {
    off: "Off (끄기)",
    low: "Low (빠름)",
    medium: "Medium (균형)",
    high: "High (깊음)",
    xhigh: "XHigh (최대)",
  },
  modalProviderTab: "agy",
  activeView: "home", // 'home' | 'thread' | 'threads_hub'
  threads: [],
  currentThread: null,
  draftPapers: [],
  sidebarSearchQuery: "",
  hubSearchQuery: "",
  hubFilter: "all", // 'all' | 'pinned' | 'with_paper'
  activeThreadMenuCtx: null,
  pendingDeleteThreadId: null,
  libraryPapers: [],
  quotedSelection: "",
  quotedPage: null,
  pendingCommentSelection: null,
  selectedHighlightColor: "#fff176",
  activeStreams: new Map(), // threadId -> ThreadStreamSession
  serverStreamingThreadIds: new Set(), // threadIds reported as is_streaming by backend
  threadLoadSeq: 0,
  termAbortController: null,
  activeArtifactForDownload: null,
};

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ---------- DOM Elements ----------
const linerSidebar = document.getElementById("linerSidebar");
const railMorePopover = document.getElementById("railMorePopover");
const workspaceSplit = document.getElementById("workspaceSplit");
const chatPane = document.getElementById("chatPane");
const pdfPane = document.getElementById("pdfPane");
const splitResizer = document.getElementById("splitResizer");
const homeHeroSection = document.getElementById("homeHeroSection");
const homeBelowComposer = document.getElementById("homeBelowComposer");
const homeRecentStrip = document.getElementById("homeRecentStrip");
const homeLibrarySubtext = document.getElementById("homeLibrarySubtext");
const threadsHubSection = document.getElementById("threadsHubSection");
const threadsHubList = document.getElementById("threadsHubList");
const messagesContainer = document.getElementById("messagesContainer");
const chatScrollArea = document.getElementById("chatScrollArea");
const chatInput = document.getElementById("chatInput");
const composerContextBar = document.getElementById("composerContextBar");
const threadTitleWrap = document.getElementById("threadTitleWrap");
const threadTitleEl = document.getElementById("threadTitleEl");
const headerThreadGroup = document.getElementById("headerThreadGroup");
const headerThreadIcon = document.getElementById("headerThreadIcon");
const btnHeaderPinBadge = document.getElementById("btnHeaderPinBadge");
const headerHubGroup = document.getElementById("headerHubGroup");
const headerHubCountBadge = document.getElementById("headerHubCountBadge");
const headerHomeGroup = document.getElementById("headerHomeGroup");
const btnHeaderBackHome = document.getElementById("btnHeaderBackHome");
const sidebarThreadCountBadge = document.getElementById("sidebarThreadCountBadge");
const sidebarThreadSearchInput = document.getElementById("sidebarThreadSearchInput");
const btnClearSidebarSearch = document.getElementById("btnClearSidebarSearch");
const hubThreadSearchInput = document.getElementById("hubThreadSearchInput");
const btnClearHubSearch = document.getElementById("btnClearHubSearch");
const threadActionPopover = document.getElementById("threadActionPopover");
const threadPopPinLabel = document.getElementById("threadPopPinLabel");
const deleteThreadModal = document.getElementById("deleteThreadModal");
const deleteThreadDesc = document.getElementById("deleteThreadDesc");
const modelSelect = document.getElementById("modelSelect");
const thinkSelect = document.getElementById("thinkSelect");
const authStatusDot = document.getElementById("authStatusDot");
const authBtnLabel = document.getElementById("authBtnLabel");
const pdfFileInput = document.getElementById("pdfFileInput");
const sourcesCardList = document.getElementById("sourcesCardList");
const artifactsCardList = document.getElementById("artifactsCardList");
const threadSideCards = document.getElementById("threadSideCards");
const btnToggleArtifactsCompact = document.getElementById("btnToggleArtifactsCompact");
const artifactCountBadge = document.getElementById("artifactCountBadge");
const btnPrevParagraphPill = document.getElementById("btnPrevParagraphPill");
const btnNextParagraphPill = document.getElementById("btnNextParagraphPill");
const btnSendChat = document.getElementById("btnSendChat");
const btnStopStream = document.getElementById("btnStopStream");
const btnOpenLibrary = document.getElementById("btnOpenLibrary");
const sourceHoverTooltip = document.getElementById("sourceHoverTooltip");

const termDrawer = document.getElementById("termDrawer");
const termDrawerTitle = document.getElementById("termDrawerTitle");
const termDrawerContent = document.getElementById("termDrawerContent");
const termFollowupsWrap = document.getElementById("termFollowupsWrap");
const termFollowupsList = document.getElementById("termFollowupsList");

// ---------- Toast Helper ----------
function showToast(msg) {
  const container = document.getElementById("toastContainer");
  if (!container) return;
  const el = document.createElement("div");
  el.className = "toast-item";
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 2800);
}

// ---------- Bilingual TTS ("읽어주기") ----------
let lastTermPlainText = "";

function speakText(text) {
  const clean = String(text || "")
    .replace(/\[\[([^\[\]]+)\]\]/g, "$1")
    .replace(/\$\$[\s\S]+?\$\$/g, " 수식 ")
    .replace(/\$[^$\n]+\$/g, " ")
    .replace(/\[\d+\]/g, "")
    .replace(/[#*_`>~]/g, "")
    .trim();
  if (!clean) return;

  const hangulCount = (clean.match(/[\uac00-\ud7a3]/g) || []).length;
  const isKorean = hangulCount > clean.length * 0.12;
  const stopBtn = document.getElementById("btnGlobalTtsStop");

  const voices = "speechSynthesis" in window ? window.speechSynthesis.getVoices() : [];
  const desktopBridge = /** @type {any} */ (window).scholinarDesktop;
  if (desktopBridge && (!("speechSynthesis" in window) || voices.length === 0)) {
    stopBtn?.classList.remove("hidden");
    desktopBridge.speakSystem(clean, isKorean).finally(() => {
      stopBtn?.classList.add("hidden");
    });
    return;
  }

  if (!("speechSynthesis" in window)) {
    showToast("음성 합성을 사용할 수 없습니다.");
    return;
  }

  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(clean);
  utter.lang = isKorean ? "ko-KR" : "en-US";
  utter.rate = isKorean ? 1.04 : 1.0;

  const preferred = voices.find((v) =>
    isKorean ? v.lang.startsWith("ko") : v.lang.startsWith("en")
  );
  if (preferred) utter.voice = preferred;

  utter.onstart = () => stopBtn?.classList.remove("hidden");
  utter.onend = () => stopBtn?.classList.add("hidden");
  utter.onerror = () => stopBtn?.classList.add("hidden");

  window.speechSynthesis.speak(utter);
}

document.getElementById("btnGlobalTtsStop")?.addEventListener("click", () => {
  window.speechSynthesis?.cancel();
  /** @type {any} */ (window).scholinarDesktop?.stopSpeakSystem?.();
  document.getElementById("btnGlobalTtsStop")?.classList.add("hidden");
});

// ---------- Initialize PDF Reader ----------
const pdfReader = new ScholinarPdfReader({
  onAddQuoteToChat: (quoteText, pageNumber) => {
    state.quotedSelection = quoteText;
    state.quotedPage = pageNumber;
    renderComposerContextBar();
    updateSendButtonVisual();
    chatInput?.focus();
  },
  onAskInChat: (questionText, quoteText, pageNumber) => {
    state.quotedSelection = quoteText || "";
    state.quotedPage = pageNumber || null;
    renderComposerContextBar();
    sendChatMessage({ message: questionText, skill: "qa" });
  },
  onTriggerPaperSummary: (paperId) => {
    sendChatMessage({
      message: "매우 빠르게 읽는 것을 도와줘",
      skill: "quick_summary",
      paperId,
    });
  },
  onSpeakText: (txt) => speakText(txt),
  onOpenCommentModal: (selState) => openCommentModal(selState),
  onToast: (m) => showToast(m),
  getModelConfig: () => ({
    provider: state.provider,
    model_family: state.modelFamily,
    think_level: state.thinkLevel,
  }),
  onAllTabsClosed: () => {
    syncComposerPaperUiState();
  },
});

const DEFAULT_THREAD_TITLE_SET = new Set([
  "",
  "논문 속독",
  "새 스레드",
  "새 학술 스레드",
  "제목 없는 스레드",
]);

function isDefaultThreadTitleClient(title = "") {
  return DEFAULT_THREAD_TITLE_SET.has(String(title || "").trim());
}

function formatCleanPaperTitleForThread(paperOrTitle, maxLen = 46) {
  const raw =
    typeof paperOrTitle === "string"
      ? paperOrTitle
      : paperOrTitle?.title || paperOrTitle?.filename || "";
  const clean = String(raw || "")
    .replace(/\.pdf$/i, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "새 스레드";
  if (clean.length <= maxLen) return clean;
  const sliced = clean.slice(0, maxLen);
  const lastSpace = sliced.lastIndexOf(" ");
  if (lastSpace >= Math.floor(maxLen * 0.58)) {
    return `${sliced.slice(0, lastSpace).replace(/[,:;.\-–—]+$/, "")}…`;
  }
  return `${sliced.replace(/[,:;.\-–—]+$/, "")}…`;
}

function formatRelativeTimeKo(unixSec) {
  const tsMs = Number(unixSec || 0) * 1000;
  if (!tsMs || isNaN(tsMs)) return "";
  const now = Date.now();
  const diffSec = Math.max(0, Math.floor((now - tsMs) / 1000));
  if (diffSec < 60) return "방금 전";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}분 전`;

  const nowDate = new Date(now);
  const todayStart = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate()
  ).getTime();
  const yesterdayStart = todayStart - 86400 * 1000;

  if (tsMs >= todayStart) {
    return `${Math.max(1, Math.floor(diffSec / 3600))}시간 전`;
  }
  if (tsMs >= yesterdayStart) {
    return "어제";
  }
  const days = Math.floor((todayStart - tsMs) / (86400 * 1000)) + 1;
  if (days < 7) return `${days}일 전`;

  const dt = new Date(tsMs);
  const m = dt.getMonth() + 1;
  const d = dt.getDate();
  if (dt.getFullYear() === nowDate.getFullYear()) {
    return `${m}월 ${d}일`;
  }
  return `${dt.getFullYear()}.${String(m).padStart(2, "0")}.${String(d).padStart(2, "0")}`;
}

function groupThreadsByDateAndPin(threads = []) {
  const nowDate = new Date();
  const todayStart = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate()
  ).getTime();
  const yesterdayStart = todayStart - 86400 * 1000;
  const sevenDaysStart = todayStart - 6 * 86400 * 1000;
  const thirtyDaysStart = todayStart - 29 * 86400 * 1000;

  const buckets = {
    pinned: { key: "pinned", label: "고정됨", items: [] },
    today: { key: "today", label: "오늘", items: [] },
    yesterday: { key: "yesterday", label: "어제", items: [] },
    week: { key: "week", label: "지난 7일", items: [] },
    month: { key: "month", label: "지난 30일", items: [] },
    older: { key: "older", label: "이전", items: [] },
  };

  for (const th of threads) {
    if (th.pinned) {
      buckets.pinned.items.push(th);
      continue;
    }
    const tsMs = Number(th.updated_at || th.created_at || 0) * 1000;
    if (tsMs >= todayStart) buckets.today.items.push(th);
    else if (tsMs >= yesterdayStart) buckets.yesterday.items.push(th);
    else if (tsMs >= sevenDaysStart) buckets.week.items.push(th);
    else if (tsMs >= thirtyDaysStart) buckets.month.items.push(th);
    else buckets.older.items.push(th);
  }

  return Object.values(buckets).filter((b) => b.items.length > 0);
}

function filterThreadsByQuery(threads = [], query = "", mode = "all") {
  const q = String(query || "").trim().toLowerCase();
  return threads.filter((th) => {
    if (mode === "pinned" && !th.pinned) return false;
    if (
      mode === "with_paper" &&
      !th.active_paper_id &&
      !(Number(th.paper_count) > 0) &&
      !(Array.isArray(th.paper_ids) && th.paper_ids.length > 0)
    ) {
      return false;
    }
    if (!q) return true;
    const hay = [
      th.title || "",
      th.primary_paper_title || "",
      th.last_message_preview || "",
      ...(Array.isArray(th.papers_lite) ? th.papers_lite.map((p) => p.title || "") : []),
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}

function syncComposerPaperUiState() {
  const hasPaper =
    state.activeView === "home"
      ? state.draftPapers.length > 0
      : Boolean(
          state.currentThread?.active_paper_id ||
            (state.currentThread?.papers && state.currentThread.papers.length > 0) ||
            pdfReader.activePaperId
        );

  btnOpenLibrary?.classList.toggle("has-active-paper", hasPaper);
  if (!chatInput) return;
  if (state.activeView === "home") {
    chatInput.placeholder = hasPaper
      ? "첨부한 논문에 대해 질문하거나 위쪽 학술 스킬을 선택해 보세요"
      : "연구 주제를 질문하거나 arXiv 번호 · DOI · PDF 링크를 입력하세요";
  } else {
    chatInput.placeholder = hasPaper
      ? "논문에 대해 질문하거나 추가 분석 주제를 입력해 주세요"
      : "연구 주제를 질문하거나 논문 PDF를 첨부해 주세요";
  }
}

function syncThreadCountBadges() {
  const count = state.threads.length;
  if (sidebarThreadCountBadge) {
    sidebarThreadCountBadge.textContent = String(count);
    sidebarThreadCountBadge.classList.toggle("hidden", count === 0);
  }
  if (headerHubCountBadge) {
    headerHubCountBadge.textContent = String(count);
  }
}

async function refreshThreadsListFromServer() {
  try {
    const resp = await fetch("/api/threads");
    if (resp.ok) {
      state.threads = await resp.json();
      const nextServerStreaming = new Set();
      for (const th of state.threads) {
        if (th.is_streaming) {
          nextServerStreaming.add(th.id);
        }
      }
      state.serverStreamingThreadIds = nextServerStreaming;
      syncThreadCountBadges();
      syncComposerStreamButtons();
    }
  } catch {}
}

function updateParagraphNavPills(idx, total = 0) {
  const nIdx = Number(idx);
  const nTotal = Number(total || 0);
  if (!isNaN(nIdx) && nIdx >= 0) {
    btnPrevParagraphPill?.classList.toggle("hidden", nIdx <= 0);
    if (btnNextParagraphPill) {
      btnNextParagraphPill.classList.remove("hidden");
      const labelSpan = btnNextParagraphPill.querySelector("span");
      if (labelSpan) {
        labelSpan.textContent =
          nTotal > 0 ? `다음 문단 (${nIdx + 1}/${nTotal}) →` : `다음 문단 →`;
      }
      if (nTotal > 0 && nIdx >= nTotal - 1) {
        btnNextParagraphPill.classList.add("hidden");
      }
    }
  } else {
    btnPrevParagraphPill?.classList.add("hidden");
    btnNextParagraphPill?.classList.add("hidden");
  }
}

function findPreviousUserPromptForElement(assistantEl) {
  let prev = assistantEl?.previousElementSibling;
  while (prev) {
    if (prev.classList?.contains("msg-user-wrap")) {
      const bubble = prev.querySelector(".msg-user-bubble");
      return bubble?.textContent?.trim() || "";
    }
    prev = prev.previousElementSibling;
  }
  return "";
}

function handleRegenerateFromElement(assistantEl) {
  const prompt = findPreviousUserPromptForElement(assistantEl);
  if (!prompt) {
    showToast("다시 생성할 이전 질문을 찾을 수 없습니다.");
    return;
  }
  sendChatMessage({ message: prompt, skill: "auto" });
}

// ---------- Show / Open PDF Pane ----------
async function openPaperInRightPane(paperId, focusPara = null) {
  if (!paperId) return;
  let paperMeta =
    state.libraryPapers.find((p) => p.id === paperId) ||
    (state.currentThread?.papers || []).find((p) => p.id === paperId);

  if (!paperMeta) {
    const resp = await fetch(`/api/papers/${paperId}`);
    if (resp.ok) paperMeta = await resp.json();
  }
  if (!paperMeta) return;

  pdfPane.classList.remove("hidden");
  splitResizer.classList.remove("hidden");
  workspaceSplit.classList.add("pdf-open");
  threadSideCards.classList.remove("floating-open");
  btnToggleArtifactsCompact.classList.remove("hidden");
  btnOpenLibrary?.classList.add("has-active-paper");
  chatInput.placeholder = "논문에 대해 질문하거나 작성할 주제를 설명해 주세요";

  await pdfReader.openPaper(paperMeta);
  if (focusPara) {
    pdfReader.focusParagraph(focusPara);
  }
}

// ---------- Startup Initialization ----------
async function bootstrap() {
  try {
    const [statusResp, papersResp, threadsResp] = await Promise.all([
      fetch("/api/status"),
      fetch("/api/papers"),
      fetch("/api/threads"),
    ]);

    if (statusResp.ok) {
      const st = await statusResp.json();
      applyEngineStatus(st);
    }
    if (papersResp.ok) {
      state.libraryPapers = await papersResp.json();
    }
    if (threadsResp.ok) {
      state.threads = await threadsResp.json();
      state.serverStreamingThreadIds = new Set(
        state.threads.filter((t) => t.is_streaming).map((t) => t.id)
      );
    }
    syncThreadCountBadges();

    const startupPref = state.engineStatus?.settings?.startup_view || "home";
    if (startupPref === "last_thread" && state.threads.length > 0) {
      await loadThread(state.threads[0].id);
    } else {
      await enterHomeDraftView();
    }
  } catch (err) {
    showToast(`초기화 오류: ${err.message}`);
  }
}

function getActiveModelCatalog(provider = state.provider) {
  return provider === "gemini_api" ? state.apiModels : state.agyModels;
}

function applyEngineStatus(st) {
  state.engineStatus = st;
  state.agyModels = st.agy_models || [];
  state.apiModels = st.api_models || [];
  if (st.think_labels) state.thinkLabels = st.think_labels;

  const saved = st.settings || {};
  state.provider = saved.provider || st.provider || "agy";
  if (state.provider === "gemini_api") {
    state.modelFamily = saved.api_model || state.apiModels[0]?.id || "gemini-2.5-flash";
    state.thinkLevel = saved.api_think_level || "low";
  } else {
    state.modelFamily = saved.model_family || state.agyModels[0]?.id || "gemini-4-neon";
    state.thinkLevel = saved.think_level || "low";
  }

  const avatarEl = document.getElementById("btnAvatarProfile");
  if (avatarEl) {
    avatarEl.textContent = (saved.user_initial || "배").slice(0, 2);
  }
  const engineLbl = document.getElementById("sidebarEngineLabel");
  if (engineLbl) {
    engineLbl.textContent =
      state.provider === "gemini_api" ? "Gemini API 연동" : "Antigravity 연동";
  }

  renderHeaderAiControls();
  updateAuthIndicator();
}

function updateAuthIndicator() {
  const st = state.engineStatus;
  if (!st) return;
  const isReady =
    state.provider === "gemini_api"
      ? Boolean(st.gemini_api_configured)
      : Boolean(st.agy?.logged_in);

  if (authStatusDot) {
    authStatusDot.classList.remove("ok", "warn");
    authStatusDot.classList.add(isReady ? "ok" : "warn");
  }
  if (authBtnLabel) {
    if (state.provider === "gemini_api") {
      authBtnLabel.textContent = isReady ? "API 연결됨" : "API 키 설정";
    } else {
      authBtnLabel.textContent = isReady ? "Antigravity" : "로그인 설정";
    }
  }
}

function populateModelAndThinkDropdowns(
  modelEl,
  thinkEl,
  provider,
  selectedModel,
  selectedThink
) {
  const catalog = getActiveModelCatalog(provider);
  if (!modelEl || !thinkEl || !catalog.length)
    return { model: selectedModel, think: selectedThink };

  modelEl.innerHTML = "";
  const chosenModelObj = catalog.find((m) => m.id === selectedModel) || catalog[0];
  catalog.forEach((m) => {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = m.label;
    if (m.id === chosenModelObj.id) opt.selected = true;
    modelEl.appendChild(opt);
  });

  const allowedThinks = chosenModelObj.thinks || ["low", "medium", "high"];
  const chosenThink = allowedThinks.includes(selectedThink)
    ? selectedThink
    : allowedThinks[0];

  thinkEl.innerHTML = "";
  allowedThinks.forEach((lv) => {
    const opt = document.createElement("option");
    opt.value = lv;
    const lbl = state.thinkLabels[lv] || lv;
    opt.textContent =
      thinkEl === thinkSelect ? `Think · ${lbl.split(" ")[0]}` : lbl;
    if (lv === chosenThink) opt.selected = true;
    thinkEl.appendChild(opt);
  });

  return { model: chosenModelObj.id, think: chosenThink };
}

function renderHeaderAiControls() {
  const synced = populateModelAndThinkDropdowns(
    modelSelect,
    thinkSelect,
    state.provider,
    state.modelFamily,
    state.thinkLevel
  );
  state.modelFamily = synced.model;
  state.thinkLevel = synced.think;
}

async function persistActiveModelAndThink() {
  const patch =
    state.provider === "gemini_api"
      ? {
          provider: "gemini_api",
          api_model: state.modelFamily,
          api_think_level: state.thinkLevel,
        }
      : {
          provider: "agy",
          model_family: state.modelFamily,
          think_level: state.thinkLevel,
        };
  try {
    const resp = await fetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (resp.ok) {
      state.engineStatus = await resp.json();
      updateAuthIndicator();
    }
  } catch {}
}

modelSelect?.addEventListener("change", async () => {
  state.modelFamily = modelSelect.value;
  renderHeaderAiControls();
  await persistActiveModelAndThink();
  showToast(`모델 변경: ${modelSelect.selectedOptions[0]?.textContent || state.modelFamily}`);
});

thinkSelect?.addEventListener("change", async () => {
  state.thinkLevel = thinkSelect.value;
  await persistActiveModelAndThink();
  showToast(`추론 강도: ${state.thinkLabels[state.thinkLevel] || state.thinkLevel}`);
});

// ---------- Expandable Liner Sidebar & ••• Popover ----------
function toggleSidebar(forceExpand = null) {
  if (!linerSidebar) return;
  const shouldCollapse =
    forceExpand !== null ? !forceExpand : !linerSidebar.classList.contains("collapsed");
  linerSidebar.classList.toggle("collapsed", shouldCollapse);
  railMorePopover?.classList.add("hidden");
  closeThreadActionPopover();
  setTimeout(() => {
    if (pdfReader.zoomSelect.value === "page-width" && pdfReader.currentPdfDoc) {
      pdfReader.pdfViewer.currentScaleValue = "page-width";
    }
  }, 260);
}

document.getElementById("btnBrandToggle")?.addEventListener("click", () => toggleSidebar());
document.getElementById("btnCollapseSidebar")?.addEventListener("click", () => toggleSidebar(false));
document.getElementById("btnExpandSidebarHeader")?.addEventListener("click", () => toggleSidebar(true));
btnHeaderBackHome?.addEventListener("click", () => enterHomeDraftView());

document.getElementById("navThreadsBtn")?.addEventListener("click", () => {
  enterThreadsHubView();
});

document.getElementById("navSkillsBtn")?.addEventListener("click", (e) => {
  e.stopPropagation();
  if (state.activeView === "threads_hub") {
    enterHomeDraftView().then(() => {
      document.getElementById("skillsDropdown")?.classList.remove("hidden");
      chatInput?.focus();
    });
    return;
  }
  document.getElementById("skillsDropdown")?.classList.remove("hidden");
  chatInput?.focus();
});

document.getElementById("btnOpenSettingsRail")?.addEventListener("click", (e) => {
  e.stopPropagation();
  closeThreadActionPopover();
  document.getElementById("skillsDropdown")?.classList.add("hidden");
  railMorePopover?.classList.toggle("hidden");
});

document.getElementById("btnAvatarProfile")?.addEventListener("click", () => {
  openSettingsModal("reading");
});

document.querySelectorAll("[data-rail-act]").forEach((item) => {
  item.addEventListener("click", () => {
    railMorePopover?.classList.add("hidden");
    const act = item.dataset.railAct;
    if (act === "settings-auth") openSettingsModal("ai");
    else if (act === "settings-pref") openSettingsModal("reading");
    else if (act === "shortcuts") openSettingsModal("shortcuts");
    else if (act === "library") openLibraryModal(false);
  });
});

document.addEventListener("click", (e) => {
  if (!railMorePopover?.contains(e.target) && !e.target.closest("#btnOpenSettingsRail")) {
    railMorePopover?.classList.add("hidden");
  }
});

// ---------- View Switching & Liner Thread Lifecycle ----------

function setActiveViewLayout(viewName) {
  state.activeView = viewName;
  closeThreadActionPopover();

  chatPane?.classList.toggle("view-home", viewName === "home");
  chatPane?.classList.toggle("view-thread", viewName === "thread");
  chatPane?.classList.toggle("view-threads-hub", viewName === "threads_hub");

  homeHeroSection?.classList.toggle("hidden", viewName !== "home");
  homeBelowComposer?.classList.toggle("hidden", viewName !== "home");
  threadsHubSection?.classList.toggle("hidden", viewName !== "threads_hub");
  messagesContainer?.classList.toggle("hidden", viewName !== "thread");
  threadSideCards?.classList.toggle("hidden", viewName !== "thread");
  if (viewName !== "thread") {
    threadSideCards?.classList.remove("floating-open");
  }

  btnHeaderBackHome?.classList.toggle("hidden", viewName === "home");
  headerHomeGroup?.classList.toggle("hidden", viewName !== "home");
  headerThreadGroup?.classList.toggle("hidden", viewName !== "thread");
  headerHubGroup?.classList.toggle("hidden", viewName !== "threads_hub");

  document
    .getElementById("navThreadsBtn")
    ?.classList.toggle("active", viewName === "threads_hub");
}

function isThreadStreaming(threadId) {
  if (!threadId) return false;
  return (
    state.activeStreams.has(threadId) ||
    state.serverStreamingThreadIds.has(threadId)
  );
}

function syncComposerStreamButtons() {
  const viewingTid = state.activeView === "thread" ? state.currentThread?.id : null;
  const streamingHere = isThreadStreaming(viewingTid);
  btnStopStream?.classList.toggle("hidden", !streamingHere);
  btnSendChat?.classList.toggle("hidden", streamingHere);
}

function abortTermStream() {
  if (state.termAbortController) {
    state.termAbortController.abort();
    state.termAbortController = null;
  }
}

async function stopThreadStream(threadId, { silent = false } = {}) {
  if (!threadId) return;
  const session = state.activeStreams.get(threadId);
  if (session) {
    session.explicitlyStopped = true;
  }
  try {
    await fetch(`/api/threads/${threadId}/chat/stop`, { method: "POST" });
  } catch {}
  if (session) {
    setTimeout(() => {
      if (state.activeStreams.get(threadId) === session) {
        session.abortController.abort();
      }
    }, 260);
  }
  state.serverStreamingThreadIds.delete(threadId);
  syncComposerStreamButtons();
  renderThreadHistoryList();
  if (state.activeView === "threads_hub") renderThreadsHub();
  if (state.activeView === "home") renderHomeViewExtras();
  if (!silent && state.currentThread?.id === threadId) {
    showToast("생성을 중지했습니다.");
  }
}

function syncHeaderThreadDisplay(th, { forceClearInput = false } = {}) {
  if (!th) return;
  if (threadTitleEl) {
    const activeInput = threadTitleWrap?.querySelector("input");
    if (forceClearInput && activeInput) {
      activeInput.remove();
    }
    if (!threadTitleWrap?.querySelector("input")) {
      threadTitleEl.textContent = th.title || "새 스레드";
    }
  }
  const isPinned = Boolean(th.pinned);
  btnHeaderPinBadge?.classList.toggle("hidden", !isPinned);
  headerThreadIcon?.classList.toggle("hidden", isPinned);
}

async function enterHomeDraftView({ keepDraftPapers = false } = {}) {
  state.threadLoadSeq++;
  abortTermStream();
  if (threadTitleWrap?.querySelector("input") && threadTitleEl) {
    threadTitleEl.textContent = "새 스레드";
  }

  state.currentThread = null;
  if (!keepDraftPapers) {
    state.draftPapers = [];
  }
  state.quotedSelection = "";
  state.quotedPage = null;
  termDrawer?.classList.add("hidden");
  await pdfReader.resetAndClose({ silent: true });

  setActiveViewLayout("home");
  syncComposerStreamButtons();
  updateParagraphNavPills(-1, 0);
  syncComposerPaperUiState();
  renderComposerContextBar();
  renderHomeViewExtras();
  renderThreadHistoryList();

  if (chatPane) chatPane.scrollTop = 0;
  chatInput?.focus();
}

function renderHomeViewExtras() {
  if (homeLibrarySubtext) {
    const n = state.libraryPapers.length;
    homeLibrarySubtext.textContent =
      n > 0 ? `저장된 논문 PDF ${n}편 바로 선택` : "저장된 논문과 하이라이트 열기";
  }
  if (!homeRecentStrip) return;

  const recentThreads = state.threads.slice(0, 3);
  if (recentThreads.length > 0) {
    homeRecentStrip.classList.remove("hidden");
    homeRecentStrip.innerHTML = `
      <div class="home-recent-header">
        <span>최근 학술 스레드</span>
        <button type="button" class="home-recent-link" id="btnHomeSeeAllThreads">전체 보기 →</button>
      </div>
      <div class="home-recent-chips">
        ${recentThreads
          .map((th) => {
            const streaming = isThreadStreaming(th.id);
            return `
          <button type="button" class="home-recent-chip ${streaming ? "is-streaming" : ""}" data-home-thread="${escapeHtml(th.id)}">
            ${
              streaming
                ? `<span class="thread-stream-dot" title="AI 답변 생성 중"></span>`
                : th.paper_count > 0 || th.active_paper_id
                ? `<span class="pdf-badge-icon">PDF</span>`
                : `<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.8 3.8h10.4a.8.8 0 0 1 .8.8v6.4a.8.8 0 0 1-.8.8H5.6L2.8 14V4.6a.8.8 0 0 1 .8-.8Z"/></svg>`
            }
            <span class="truncate-text">${escapeHtml(th.title || "새 스레드")}</span>
            <span class="home-recent-time">${
              streaming ? "생성 중..." : escapeHtml(formatRelativeTimeKo(th.updated_at))
            }</span>
          </button>
        `;
          })
          .join("")}
      </div>
    `;
    homeRecentStrip.querySelector("#btnHomeSeeAllThreads")?.addEventListener("click", () => {
      enterThreadsHubView();
    });
    homeRecentStrip.querySelectorAll("[data-home-thread]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = btn.getAttribute("data-home-thread");
        if (tid) loadThread(tid);
      });
    });
    return;
  }

  const samplePapers = state.libraryPapers.slice(0, 2);
  if (samplePapers.length > 0) {
    homeRecentStrip.classList.remove("hidden");
    homeRecentStrip.innerHTML = `
      <div class="home-recent-header">
        <span>도서관 논문으로 바로 시작</span>
      </div>
      <div class="home-recent-chips">
        ${samplePapers
          .map(
            (p) => `
          <button type="button" class="home-recent-chip" data-home-paper="${escapeHtml(p.id)}">
            <span class="pdf-badge-icon">PDF</span>
            <span class="truncate-text">${escapeHtml(p.title || p.filename)}</span>
            <span class="home-recent-time">1분 요약 →</span>
          </button>
        `
          )
          .join("")}
      </div>
    `;
    homeRecentStrip.querySelectorAll("[data-home-paper]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const pid = btn.getAttribute("data-home-paper");
        const paper = state.libraryPapers.find((x) => x.id === pid);
        if (!paper) return;
        if (!state.draftPapers.some((x) => x.id === paper.id)) {
          state.draftPapers.push(paper);
        }
        await sendChatMessage({
          message: "매우 빠르게 읽는 것을 도와줘",
          skill: "quick_summary",
          paperId: paper.id,
        });
      });
    });
    return;
  }

  homeRecentStrip.classList.add("hidden");
  homeRecentStrip.innerHTML = "";
}

async function enterThreadsHubView() {
  state.threadLoadSeq++;
  abortTermStream();
  state.quotedSelection = "";
  state.quotedPage = null;
  termDrawer?.classList.add("hidden");
  await pdfReader.resetAndClose({ silent: true });

  state.currentThread = null;
  setActiveViewLayout("threads_hub");
  syncComposerStreamButtons();
  renderComposerContextBar();
  await refreshThreadsListFromServer();
  renderThreadsHub();
  renderThreadHistoryList();
  if (chatScrollArea) chatScrollArea.scrollTop = 0;
}

function renderThreadsHub() {
  if (!threadsHubList) return;
  syncThreadCountBadges();

  const activeHubInput = threadsHubList.querySelector(".thread-inline-rename-input");
  if (activeHubInput && document.activeElement === activeHubInput) {
    activeHubInput.addEventListener("blur", () => renderThreadsHub(), { once: true });
    return;
  }

  const filtered = filterThreadsByQuery(
    state.threads,
    state.hubSearchQuery,
    state.hubFilter
  );

  if (state.threads.length === 0) {
    threadsHubList.innerHTML = `
      <div class="hub-empty-box">
        <p style="margin:0 0 12px;font-weight:600;color:var(--text-secondary);">아직 생성된 학술 스레드가 없습니다.</p>
        <p style="margin:0 0 16px;">논문 PDF를 첨부하거나 연구 질문을 보내면 주제에 맞는 스레드가 자동으로 기록됩니다.</p>
        <button type="button" class="primary-olive-btn" id="btnHubStartFirst">+ 첫 학술 스레드 시작하기</button>
      </div>
    `;
    threadsHubList.querySelector("#btnHubStartFirst")?.addEventListener("click", () => {
      enterHomeDraftView();
    });
    return;
  }

  if (filtered.length === 0) {
    threadsHubList.innerHTML = `
      <div class="hub-empty-box">
        검색 조건과 일치하는 스레드가 없습니다.
      </div>
    `;
    return;
  }

  const groups = groupThreadsByDateAndPin(filtered);
  threadsHubList.innerHTML = "";

  const pinSvg = `<span class="thread-pin-icon" title="상단 고정됨"><svg viewBox="0 0 16 16" width="12.5" height="12.5" fill="currentColor"><path d="m9.8 2.2 4 4-1.4.5-2.2 2.2.4 2.3-1.1 1.1-2.4-2.4-3.4 3.4-.8-.8 3.4-3.4-2.4-2.4 1.1-1.1 2.3.4 2.2-2.2.5-1.4Z"/></svg></span>`;
  const dotsSvg = `<svg viewBox="0 0 20 20" width="15" height="15" fill="currentColor"><circle cx="4.5" cy="10" r="1.3"/><circle cx="10" cy="10" r="1.3"/><circle cx="15.5" cy="10" r="1.3"/></svg>`;

  for (const grp of groups) {
    const block = document.createElement("div");
    block.className = "hub-group-block";
    block.innerHTML = `<div class="hub-group-title">${escapeHtml(grp.label)} (${grp.items.length})</div>`;

    for (const th of grp.items) {
      const card = document.createElement("div");
      card.className = "hub-thread-card";
      card.dataset.hubThreadId = th.id;

      const msgCnt = Number(th.message_count || 0);
      const artCnt = Number(th.artifact_count || 0);
      const paperTitle = th.primary_paper_title || "";
      const streaming = isThreadStreaming(th.id);
      if (streaming) card.classList.add("is-streaming");

      card.innerHTML = `
        <div class="hub-card-main">
          <div class="hub-card-title-row">
            ${th.pinned ? pinSvg : ""}
            <span class="hub-card-title">${escapeHtml(th.title || "새 스레드")}</span>
            ${
              streaming
                ? `<span class="hub-stream-pill"><span class="thread-stream-dot"></span>생성 중</span>`
                : ""
            }
          </div>
          ${
            th.last_message_preview
              ? `<div class="hub-card-preview">${escapeHtml(th.last_message_preview)}</div>`
              : ""
          }
          <div class="hub-card-meta-row">
            ${
              paperTitle
                ? `<span class="hub-paper-tag"><span class="pdf-badge-icon">PDF</span><span class="truncate-text">${escapeHtml(paperTitle)}</span>${
                    th.paper_count > 1 ? ` <span>+${th.paper_count - 1}</span>` : ""
                  }</span>`
                : ""
            }
            <span>대화 ${msgCnt}개</span>
            ${artCnt > 0 ? `<span>· 결과물 ${artCnt}개</span>` : ""}
          </div>
        </div>
        <div class="hub-card-right">
          <span class="hub-card-time">${escapeHtml(formatRelativeTimeKo(th.updated_at))}</span>
          <button type="button" class="subtle-icon-btn hub-card-more-btn" title="스레드 옵션">${dotsSvg}</button>
        </div>
      `;

      card.addEventListener("click", (e) => {
        if (
          e.target.closest(".hub-card-more-btn") ||
          e.target.closest("input")
        ) {
          return;
        }
        loadThread(th.id);
      });

      const moreBtn = card.querySelector(".hub-card-more-btn");
      moreBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        openThreadActionPopover({
          thread: th,
          anchorEl: /** @type {HTMLElement} */ (moreBtn),
          source: "hub",
          rowEl: card,
        });
      });

      block.appendChild(card);
    }

    threadsHubList.appendChild(block);
  }
}

async function ensureThreadCreated({
  initialTitle = "새 스레드",
  activePaperId = null,
  paperIds = [],
  titleSource = "default",
} = {}) {
  if (state.currentThread?.id) return state.currentThread;

  const mergedIds = [
    ...new Set([
      ...(activePaperId ? [activePaperId] : []),
      ...state.draftPapers.map((p) => p.id),
      ...paperIds,
    ].filter(Boolean)),
  ];
  const resolvedActive = activePaperId || mergedIds[0] || null;

  const resp = await fetch("/api/threads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: initialTitle || "새 스레드",
      active_paper_id: resolvedActive,
      paper_ids: mergedIds,
      title_source: titleSource,
    }),
  });
  if (!resp.ok) {
    throw new Error("스레드 생성에 실패했습니다.");
  }
  const created = await resp.json();
  state.currentThread = created;
  state.draftPapers = [];
  await refreshThreadsListFromServer();

  setActiveViewLayout("thread");
  syncHeaderThreadDisplay(created);
  syncComposerPaperUiState();
  renderComposerContextBar();
  renderSideCards(created);
  renderThreadHistoryList();
  return created;
}

async function loadThread(threadId, { openActivePdf = false } = {}) {
  const loadSeq = ++state.threadLoadSeq;
  abortTermStream();

  const resp = await fetch(`/api/threads/${threadId}`);
  if (loadSeq !== state.threadLoadSeq) return;
  if (!resp.ok) {
    await enterHomeDraftView();
    return;
  }
  const th = await resp.json();
  if (loadSeq !== state.threadLoadSeq) return;

  if (th.is_streaming) {
    state.serverStreamingThreadIds.add(th.id);
  } else {
    state.serverStreamingThreadIds.delete(th.id);
  }

  state.currentThread = th;
  state.draftPapers = [];
  state.quotedSelection = "";
  state.quotedPage = null;

  setActiveViewLayout("thread");
  syncComposerStreamButtons();
  syncHeaderThreadDisplay(th, { forceClearInput: true });
  termDrawer.classList.add("hidden");

  await pdfReader.syncThreadPapers(th.papers || [], th.active_paper_id);
  if (loadSeq !== state.threadLoadSeq) return;
  if (openActivePdf && (th.active_paper_id || th.papers?.[0]?.id)) {
    await openPaperInRightPane(th.active_paper_id || th.papers[0].id);
  }
  btnToggleArtifactsCompact?.classList.toggle(
    "hidden",
    pdfPane.classList.contains("hidden")
  );

  const activePaperForCount =
    state.libraryPapers.find((p) => p.id === th.active_paper_id) ||
    (th.papers || []).find((p) => p.id === th.active_paper_id);
  const paraTotal =
    activePaperForCount?.paragraphs?.length ||
    activePaperForCount?.paragraph_count ||
    0;
  updateParagraphNavPills(th.current_paragraph_idx ?? -1, paraTotal);

  syncComposerPaperUiState();
  renderComposerContextBar();
  renderMessages(th);
  renderSideCards(th);
  renderThreadHistoryList();
}

function renderMessages(thread) {
  messagesContainer.replaceChildren();
  const msgs = thread.messages || [];
  const activeSession = state.activeStreams.get(thread.id);
  const hasLiveSession = Boolean(activeSession && !activeSession.isFinished);
  const hasServerRecoveredStream = Boolean(
    !hasLiveSession && thread.is_streaming && thread.active_stream
  );

  if (msgs.length === 0 && !hasLiveSession && !hasServerRecoveredStream) {
    const primaryPaper =
      (thread.papers || []).find((p) => p.id === thread.active_paper_id) ||
      (thread.papers || [])[0] ||
      null;

    const kickoff = document.createElement("div");
    kickoff.className = "thread-kickoff-card msg-enter";

    if (primaryPaper) {
      kickoff.innerHTML = `
        <div class="tkc-top">
          <div class="tkc-paper-info">
            <span class="pdf-badge-icon">PDF</span>
            <div>
              <h3 class="tkc-title">${escapeHtml(primaryPaper.title || primaryPaper.filename)}</h3>
              <div class="tkc-meta">${
                primaryPaper.authors
                  ? `${escapeHtml(primaryPaper.authors.slice(0, 72))} · `
                  : ""
              }${primaryPaper.page_count || 1}페이지 · 논문 독해 준비됨</div>
            </div>
          </div>
          <button type="button" class="secondary-btn" id="btnKickoffOpenPdf" style="height:31px;font-size:12px;">
            원문 PDF 뷰어 열기
          </button>
        </div>
        <div class="tkc-actions">
          <button type="button" class="quick-pill accent-pill" data-tkc-skill="quick_summary" data-tkc-prompt="매우 빠르게 읽는 것을 도와줘">⚡ 1분 핵심 읽기</button>
          <button type="button" class="quick-pill" data-tkc-skill="study_kickoff" data-tkc-prompt="이 논문을 공부하기 위한 독해 브리핑을 만들어줘">🧭 독해 브리핑</button>
          <button type="button" class="quick-pill" data-tkc-skill="paragraph_start" data-tkc-prompt="한 문단씩 읽혀줘.">📖 한 문단씩 읽혀줘</button>
          <button type="button" class="quick-pill" data-tkc-skill="math_explain" data-tkc-prompt="논문에 등장하는 핵심 수식과 기호를 물리적·수학적 의미까지 해설해줘">📐 핵심 수식 해부</button>
          <button type="button" class="quick-pill" data-tkc-skill="citation_verify" data-tkc-prompt="이 논문의 핵심 주장과 실험 수치가 본문 근거와 정확히 일치하는지 인용 검증해줘">🔍 인용 검증</button>
          <button type="button" class="quick-pill" data-tkc-skill="peer_review" data-tkc-prompt="이 논문을 학회 심사위원 관점에서 강점, 약점, 한계와 보완점으로 원고 리뷰해줘">✍ 원고 리뷰</button>
        </div>
      `;
      kickoff.querySelector("#btnKickoffOpenPdf")?.addEventListener("click", () => {
        openPaperInRightPane(primaryPaper.id);
      });
      kickoff.querySelectorAll("[data-tkc-skill]").forEach((btn) => {
        btn.addEventListener("click", () => {
          sendChatMessage({
            message: btn.getAttribute("data-tkc-prompt") || "",
            skill: btn.getAttribute("data-tkc-skill") || "auto",
            paperId: primaryPaper.id,
          });
        });
      });
    } else {
      kickoff.innerHTML = `
        <div class="tkc-meta" style="font-size:13px;color:var(--text-secondary);">
          아래 입력창에 연구 질문을 입력하거나 <strong>+</strong> 버튼으로 논문 PDF를 첨부해 대화를 시작하세요.
        </div>
      `;
    }

    messagesContainer.appendChild(kickoff);
    return;
  }

  msgs.forEach((m) => {
    if (m.role === "user") {
      messagesContainer.appendChild(
        createUserMessageElement(m, {
          onOpenPaper: (pid) => openPaperInRightPane(pid),
        })
      );
    } else {
      const shell = createAssistantMessageShell({
        initialPaper: m.meta?.read_paper || null,
        onOpenPaper: (pid) => openPaperInRightPane(pid),
        onSaveDoc: (md, paper) => saveAnswerAsDocument(md, paper),
        onCreateMindmap: (md, paper) => createAnswerMindmap(md, paper),
        onSpeakText: (txt) => speakText(txt),
        onAskFollowup: (q) => sendChatMessage({ message: q, skill: "qa" }),
        onRegenerate: (el) => handleRegenerateFromElement(el),
        onCopySuccess: (msg) => showToast(msg),
      });
      shell.finalize({
        content: m.content,
        followups: m.followups || [],
        thinking: m.thinking || "",
        meta: m.meta || {},
      });
      messagesContainer.appendChild(shell.element);
    }
  });

  if (hasLiveSession && activeSession) {
    const lastMsg = msgs[msgs.length - 1];
    const userAlreadyPersisted = activeSession.userMessageId
      ? msgs.some((m) => m.id === activeSession.userMessageId)
      : Boolean(
          lastMsg &&
            lastMsg.role === "user" &&
            lastMsg.content === activeSession.userText &&
            (lastMsg.created_at || 0) >= activeSession.startedAtSec
        );
    if (!userAlreadyPersisted && activeSession.tempUserEl) {
      messagesContainer.appendChild(activeSession.tempUserEl);
    }
    const assistantAlreadyPersisted = activeSession.doneMessage?.id
      ? msgs.some((m) => m.id === activeSession.doneMessage.id)
      : false;
    if (!assistantAlreadyPersisted && activeSession.assistantShell?.element) {
      messagesContainer.appendChild(activeSession.assistantShell.element);
    }
  } else if (hasServerRecoveredStream && thread.active_stream) {
    const snap = thread.active_stream;
    const recoveredShell = createAssistantMessageShell({
      initialPaper: snap.read_paper || null,
      startedAtMs: snap.started_at || null,
      onOpenPaper: (pid) => openPaperInRightPane(pid),
      onSaveDoc: (md, paper) => saveAnswerAsDocument(md, paper),
      onCreateMindmap: (md, paper) => createAnswerMindmap(md, paper),
      onSpeakText: (txt) => speakText(txt),
      onAskFollowup: (q) => sendChatMessage({ message: q, skill: "qa" }),
      onRegenerate: (el) => handleRegenerateFromElement(el),
      onCopySuccess: (msg) => showToast(msg),
    });
    if (snap.model || snap.think_level) {
      recoveredShell.setReasoningMeta({
        model: snap.model || "",
        think_level: snap.think_level || "",
      });
    }
    if (snap.thinking) {
      recoveredShell.appendThinking(snap.thinking);
    }
    if (snap.reasoning_done) {
      recoveredShell.markReasoningDone(snap.elapsed || 0);
    }
    if (snap.content) {
      recoveredShell.setMarkdown(snap.content, true);
    }
    messagesContainer.appendChild(recoveredShell.element);
  }

  scrollChatToBottom(true);
}

function isChatNearBottom() {
  if (!chatScrollArea) return true;
  return (
    chatScrollArea.scrollHeight -
      chatScrollArea.scrollTop -
      chatScrollArea.clientHeight <
    120
  );
}

function scrollChatToBottom(force = false) {
  if (!force && !isChatNearBottom()) return;
  requestAnimationFrame(() => {
    chatScrollArea.scrollTop = chatScrollArea.scrollHeight;
  });
}

function renderSideCards(thread) {
  const papers = thread.papers || [];
  const artifacts = thread.artifacts || [];

  artifactCountBadge.textContent = String(artifacts.length + papers.length);

  if (papers.length === 0) {
    sourcesCardList.innerHTML = `<p class="empty-hint">업로드한 논문 PDF가 여기에 표시됩니다</p>`;
  } else {
    sourcesCardList.innerHTML = "";
    papers.forEach((p) => {
      const libPaper = state.libraryPapers.find((x) => x.id === p.id);
      const briefStatus =
        p.paper_brief_status || libPaper?.paper_brief_status || (p.has_paper_brief ? "ready" : "idle");
      const pillHtml =
        briefStatus === "indexing"
          ? `<button type="button" class="brief-status-pill is-indexing" title="백그라운드에서 논문 전체 구조 브리프를 생성하고 있습니다">정독 중</button>`
          : briefStatus === "ready" || briefStatus === "fallback" || p.has_paper_brief
          ? `<button type="button" class="brief-status-pill is-ready" title="클릭하여 논문 전체 구조 브리프(Paper Map) 보기">${briefStatus === "ready" ? "브리프" : "요약맵"}</button>`
          : "";

      const row = document.createElement("div");
      row.className = "source-paper-row";
      row.dataset.paperPreview = p.id;
      row.innerHTML = `
        <span class="pdf-badge-icon">PDF</span>
        <span class="truncate-text">${escapeHtml(p.title || p.filename)}</span>
        ${pillHtml}
      `;
      row.querySelector(".brief-status-pill")?.addEventListener("click", async (e) => {
        e.stopPropagation();
        try {
          const resp = await fetch(`/api/papers/${p.id}/brief`);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const data = await resp.json();
          openArtifactViewerModal({
            title: `${(p.title || p.filename).slice(0, 28)} — 논문 전체 브리프`,
            kind: "document",
            content: data.paper_brief || "아직 생성된 브리프가 없습니다.",
          });
        } catch (err) {
          showToast(`브리프 불러오기 실패: ${err.message}`);
        }
      });
      row.addEventListener("click", () => openPaperInRightPane(p.id));
      sourcesCardList.appendChild(row);
    });
  }

  if (artifacts.length === 0) {
    artifactsCardList.classList.add("empty");
    artifactsCardList.innerHTML = `
      <div class="empty-artifacts-illust">
        <svg viewBox="0 0 88 34" width="82" height="32" fill="none">
          <g transform="rotate(-7 16 18)">
            <rect x="3" y="5" width="24" height="24" rx="5" fill="#d8dad7"/>
            <circle cx="10" cy="17" r="2" fill="#ffffff"/>
            <circle cx="19" cy="12" r="1.8" fill="#ffffff"/>
            <circle cx="19" cy="22" r="1.8" fill="#ffffff"/>
            <path d="M11.8 16.2 17.3 12.8M11.8 17.8l5.5 3.4" stroke="#ffffff" stroke-width="1.3"/>
          </g>
          <g>
            <rect x="30" y="3" width="26" height="26" rx="5" fill="#cfd2ce" stroke="#ffffff" stroke-width="1.5"/>
            <rect x="35" y="9" width="16" height="14" rx="1.5" stroke="#ffffff" stroke-width="1.3"/>
            <path d="M35 13.5h16M35 18h16M41 9v14" stroke="#ffffff" stroke-width="1.2"/>
          </g>
          <g transform="rotate(7 70 18)">
            <rect x="58" y="5" width="24" height="24" rx="5" fill="#d8dad7" stroke="#ffffff" stroke-width="1.5"/>
            <path d="M65 10h7l4 4v9a1 1 0 0 1-1 1H65a1 1 0 0 1-1-1V11a1 1 0 0 1 1-1Z" fill="#ffffff"/>
            <path d="M72 10v4h4" stroke="#d8dad7" stroke-width="1.2"/>
          </g>
        </svg>
      </div>
      <p class="empty-hint">이 스레드에서 만든 모든 결과물을 확인하세요</p>
    `;
  } else {
    artifactsCardList.classList.remove("empty");
    artifactsCardList.innerHTML = "";
    const docIcon = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="#5f711f" stroke-width="1.4"><path d="M9.5 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V5.5L9.5 2Z"/><path d="M9.5 2v3.5H13"/></svg>`;
    const mmIcon = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="#5f711f" stroke-width="1.4"><rect x="2" y="6.5" width="3" height="3" rx="0.7"/><rect x="11" y="2.5" width="3" height="3" rx="0.7"/><rect x="11" y="10.5" width="3" height="3" rx="0.7"/><path d="M5 8h3M8 8V4h3M8 8v4h3"/></svg>`;
    artifacts.forEach((art) => {
      const row = document.createElement("div");
      row.className = "artifact-row";
      row.innerHTML = `
        <span style="display:inline-flex;flex-shrink:0;">${art.kind === "mindmap" ? mmIcon : docIcon}</span>
        <span class="truncate-text">${escapeHtml(art.title)}</span>
        <button type="button" class="artifact-del-btn" title="결과물 삭제">✕</button>
      `;
      row.addEventListener("click", (e) => {
        if (e.target.closest(".artifact-del-btn")) return;
        openArtifactViewerModal(art);
      });
      row.querySelector(".artifact-del-btn")?.addEventListener("click", async (e) => {
        e.stopPropagation();
        const delResp = await fetch(`/api/artifacts/${art.id}`, { method: "DELETE" });
        if (delResp.ok) {
          state.currentThread.artifacts = (state.currentThread.artifacts || []).filter(
            (a) => a.id !== art.id
          );
          renderSideCards(state.currentThread);
          showToast("결과물을 삭제했습니다.");
        } else {
          showToast("결과물 삭제에 실패했습니다.");
        }
      });
      artifactsCardList.appendChild(row);
    });
  }
}

function renderComposerContextBar() {
  const items = [];

  if (state.activeView === "home" && state.draftPapers.length > 0) {
    for (const p of state.draftPapers) {
      items.push(`
        <div class="context-paper-chip" data-draft-paper="${escapeHtml(p.id)}">
          <span class="pdf-badge-icon">PDF</span>
          <span class="context-paper-title">${escapeHtml(p.title || p.filename)}</span>
          <button type="button" class="context-paper-open-btn" data-open-draft-pdf="${escapeHtml(p.id)}">원문 열기</button>
          <button type="button" class="icon-close-btn" data-remove-draft-pdf="${escapeHtml(p.id)}" style="width:18px;height:18px;" title="첨부 해제">✕</button>
        </div>
      `);
    }
  }

  if (state.quotedSelection) {
    const pTag = state.quotedPage ? `${state.quotedPage}p` : "선택 구절";
    items.push(`
      <div class="context-quote-chip">
        <span><strong>${escapeHtml(pTag)}:</strong></span>
        <span class="context-quote-text">${escapeHtml(state.quotedSelection)}</span>
        <button type="button" class="icon-close-btn" id="btnClearQuote" style="width:18px;height:18px;">✕</button>
      </div>
    `);
  }

  if (items.length === 0) {
    composerContextBar.classList.add("hidden");
    composerContextBar.innerHTML = "";
  } else {
    composerContextBar.classList.remove("hidden");
    composerContextBar.innerHTML = items.join("");
    composerContextBar.querySelector("#btnClearQuote")?.addEventListener("click", () => {
      state.quotedSelection = "";
      state.quotedPage = null;
      renderComposerContextBar();
      updateSendButtonVisual();
    });
    composerContextBar.querySelectorAll("[data-remove-draft-pdf]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.getAttribute("data-remove-draft-pdf");
        state.draftPapers = state.draftPapers.filter((x) => x.id !== pid);
        syncComposerPaperUiState();
        renderComposerContextBar();
      });
    });
    composerContextBar.querySelectorAll("[data-open-draft-pdf]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const pid = btn.getAttribute("data-open-draft-pdf");
        const paper = state.draftPapers.find((x) => x.id === pid);
        if (paper) {
          await attachPaperToCurrentThread(paper);
        }
      });
    });
  }
}

function updateSendButtonVisual() {
  const hasContent = Boolean(chatInput?.value.trim());
  btnSendChat?.classList.toggle("has-text", hasContent);
}

// ---------- Floating Citation & Source Hover Preview Tooltip (Frame 2) ----------
let tooltipHideTimer = null;

document.addEventListener("mouseover", async (e) => {
  const citeBtn = e.target.closest("[data-cite-page]");
  const paperLink = e.target.closest("[data-paper-preview]");
  if (!citeBtn && !paperLink) return;

  clearTimeout(tooltipHideTimer);
  const pid =
    paperLink?.dataset.paperPreview ||
    pdfReader.activePaperId ||
    state.currentThread?.active_paper_id;
  const paper =
    state.libraryPapers.find((p) => p.id === pid) ||
    (state.currentThread?.papers || []).find((p) => p.id === pid);
  if (!paper || !sourceHoverTooltip) return;

  const targetEl = citeBtn || paperLink;
  const rect = targetEl.getBoundingClientRect();
  const pageNum = citeBtn ? parseInt(citeBtn.dataset.citePage || "1", 10) : null;

  let snippet = "";
  if (pageNum && pdfReader.activePaperId === paper.id) {
    snippet = await pdfReader.getPageSnippet(pageNum);
  }

  sourceHoverTooltip.innerHTML = `
    <div class="sht-top">
      <span class="pdf-badge-icon">PDF</span>
      <span>pdf${pageNum ? ` · ${pageNum}페이지` : ` · ${paper.page_count || 1}페이지`}</span>
    </div>
    <div class="sht-title">${escapeHtml(paper.title || paper.filename)}</div>
    ${snippet ? `<div class="sht-snippet">${escapeHtml(snippet)}</div>` : ""}
  `;

  sourceHoverTooltip.classList.remove("hidden");
  const tipLeft = Math.min(window.innerWidth - 325, Math.max(12, rect.left));
  const tipTop = rect.bottom + 8 > window.innerHeight - 110 ? rect.top - 92 : rect.bottom + 7;
  sourceHoverTooltip.style.left = `${tipLeft}px`;
  sourceHoverTooltip.style.top = `${Math.max(8, tipTop)}px`;
});

document.addEventListener("mouseout", (e) => {
  if (e.target.closest("[data-cite-page]") || e.target.closest("[data-paper-preview]")) {
    tooltipHideTimer = setTimeout(() => {
      sourceHoverTooltip?.classList.add("hidden");
    }, 100);
  }
});

const PAPER_REQUIRED_SKILLS = new Set([
  "quick_summary",
  "study_kickoff",
  "paragraph_start",
  "paragraph_next",
  "paragraph_prev",
  "paragraph_jump",
  "citation_verify",
  "add_citation",
  "peer_review",
]);

function hasInlinePaperUrlOrId(text = "") {
  return /(https?:\/\/\S+\.pdf|https?:\/\/arxiv\.org\/(?:abs|pdf)\/\d{4}\.\d{4,5}(?:v\d+)?|\barXiv:\s*\d{4}\.\d{4,5}(?:v\d+)?|https?:\/\/(?:dx\.)?doi\.org\/\S+|\bdoi:\s*10\.\d{4,9}\/\S+)/i.test(
    String(text || "")
  );
}

// ---------- Send Chat & Stream SSE ----------
async function sendChatMessage({
  message,
  skill = "auto",
  paperId = null,
} = {}) {
  const text = (message !== undefined ? message : chatInput.value).trim();
  if (!text) return;

  const threadPaperIds = new Set(
    (state.currentThread?.paper_ids || []).concat(
      (state.currentThread?.papers || []).map((p) => p.id)
    )
  );
  const validReaderPid =
    pdfReader.activePaperId &&
    (!state.currentThread || threadPaperIds.has(pdfReader.activePaperId))
      ? pdfReader.activePaperId
      : null;

  const candidatePid =
    paperId ||
    validReaderPid ||
    state.currentThread?.active_paper_id ||
    state.draftPapers[state.draftPapers.length - 1]?.id ||
    null;

  // Guard paper-only reading skills before creating a dead empty thread
  if (!candidatePid && PAPER_REQUIRED_SKILLS.has(skill) && !hasInlinePaperUrlOrId(text)) {
    showToast("먼저 분석할 논문 PDF를 첨부하거나 도서관에서 선택해 주세요.");
    openLibraryModal(false);
    return;
  }

  if (state.currentThread?.id && isThreadStreaming(state.currentThread.id)) {
    showToast("현재 스레드에서 답변을 생성 중입니다. 완료 후 보내거나 중지 버튼을 눌러주세요.");
    return;
  }

  const isFirstTurnOfNewThread = !state.currentThread;
  if (!state.currentThread) {
    const draftPaperObj =
      state.draftPapers.find((p) => p.id === candidatePid) ||
      state.libraryPapers.find((p) => p.id === candidatePid) ||
      null;
    const seedTitle = draftPaperObj
      ? formatCleanPaperTitleForThread(draftPaperObj)
      : "새 스레드";
    try {
      await ensureThreadCreated({
        initialTitle: seedTitle,
        activePaperId: candidatePid,
        titleSource: draftPaperObj ? "paper" : "default",
      });
    } catch (err) {
      showToast(err.message || "스레드를 생성하지 못했습니다.");
      return;
    }
  }

  const streamCtrl = new AbortController();
  const streamThreadId = state.currentThread.id;
  const isViewingThisThread = () =>
    state.activeView === "thread" && state.currentThread?.id === streamThreadId;

  if (message === undefined) {
    chatInput.value = "";
    chatInput.style.height = "auto";
  }
  updateSendButtonVisual();

  const sentQuote = state.quotedSelection;
  const sentQuotePage = state.quotedPage;
  state.quotedSelection = "";
  state.quotedPage = null;
  renderComposerContextBar();

  if ((state.currentThread.messages || []).length === 0) {
    messagesContainer.replaceChildren();
  }

  const activePid = candidatePid || state.currentThread.active_paper_id || null;
  const activePaperObj =
    state.libraryPapers.find((p) => p.id === activePid) ||
    (state.currentThread.papers || []).find((p) => p.id === activePid) ||
    null;

  const tempUserEl = createUserMessageElement(
    {
      content: text,
      meta: {
        quoted_selection: sentQuote,
        quoted_page: sentQuotePage,
        attached_paper: activePaperObj
          ? {
              id: activePaperObj.id,
              title: activePaperObj.title,
              filename: activePaperObj.filename,
            }
          : null,
      },
    },
    { onOpenPaper: (pid) => openPaperInRightPane(pid) }
  );
  messagesContainer.appendChild(tempUserEl);

  const assistantShell = createAssistantMessageShell({
    initialPaper: activePaperObj,
    onOpenPaper: (pid) => openPaperInRightPane(pid),
    onSaveDoc: (md, paper) => saveAnswerAsDocument(md, paper),
    onCreateMindmap: (md, paper) => createAnswerMindmap(md, paper),
    onSpeakText: (txt) => speakText(txt),
    onAskFollowup: (q) => sendChatMessage({ message: q, skill: "qa" }),
    onRegenerate: (el) => handleRegenerateFromElement(el),
    onCopySuccess: (msg) => showToast(msg),
  });
  messagesContainer.appendChild(assistantShell.element);
  scrollChatToBottom(true);

  const session = {
    threadId: streamThreadId,
    abortController: streamCtrl,
    tempUserEl,
    assistantShell,
    userText: text,
    startedAtSec: Date.now() / 1000 - 2,
    userMessageId: null,
    doneMessage: null,
    isFinished: false,
    explicitlyStopped: false,
  };
  state.activeStreams.set(streamThreadId, session);
  syncComposerStreamButtons();
  renderThreadHistoryList();

  try {
    const resp = await fetch(`/api/threads/${streamThreadId}/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: text,
        paper_id: activePid,
        quoted_selection: sentQuote,
        quoted_page: sentQuotePage,
        skill,
        provider: state.provider,
        model_family: state.modelFamily,
        think_level: state.thinkLevel,
      }),
      signal: streamCtrl.signal,
    });

    if (!resp.ok || !resp.body) {
      const errBody = await resp.json().catch(() => ({}));
      throw new Error(errBody.detail || `HTTP ${resp.status}`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop() || "";

      for (const rawEv of events) {
        const line = rawEv.trim();
        if (!line.startsWith("data: ")) continue;
        let evt;
        try {
          evt = JSON.parse(line.slice(6));
        } catch {
          continue;
        }

        if (evt.type === "user_saved" && evt.message) {
          session.userMessageId = evt.message.id || null;
          if (evt.message.id) {
            const existingPersistedEl = isViewingThisThread()
              ? messagesContainer.querySelector(
                  `[data-msg-id="${CSS.escape(String(evt.message.id))}"]`
                )
              : null;
            if (
              existingPersistedEl &&
              existingPersistedEl !== session.tempUserEl &&
              session.tempUserEl.isConnected
            ) {
              session.tempUserEl.remove();
            } else {
              session.tempUserEl.dataset.msgId = String(evt.message.id);
            }
          }
          if (isViewingThisThread() && state.currentThread) {
            state.currentThread.messages = state.currentThread.messages || [];
            if (!state.currentThread.messages.some((m) => m.id === evt.message.id)) {
              state.currentThread.messages.push(evt.message);
            }
          }
        } else if (evt.type === "thread_updated" && evt.thread) {
          if (
            isViewingThisThread() &&
            state.currentThread &&
            (!state.currentThread.title_locked || evt.thread.title_source === "user")
          ) {
            state.currentThread.title = evt.thread.title || state.currentThread.title;
            state.currentThread.title_source =
              evt.thread.title_source || state.currentThread.title_source;
            syncHeaderThreadDisplay(state.currentThread);
          }
          const idx = state.threads.findIndex((t) => t.id === evt.thread.id);
          if (idx !== -1 && evt.thread.title && !state.threads[idx].title_locked) {
            state.threads[idx].title = evt.thread.title;
            renderThreadHistoryList();
            if (state.activeView === "threads_hub") renderThreadsHub();
            if (state.activeView === "home") renderHomeViewExtras();
          }
        } else if (evt.type === "paper_read") {
          assistantShell.setReadPaper(evt.paper);
          if (
            isViewingThisThread() &&
            evt.paper?.id &&
            !pdfPane.classList.contains("hidden") &&
            pdfReader.activePaperId !== evt.paper.id
          ) {
            await openPaperInRightPane(evt.paper.id);
          }
        } else if (evt.type === "focus_paragraph") {
          if (isViewingThisThread()) {
            const pIdx = Number(
              evt.paragraph?.index ?? state.currentThread?.current_paragraph_idx ?? 0
            );
            const pTotal = Number(evt.total || 0);
            updateParagraphNavPills(pIdx, pTotal);
            await openPaperInRightPane(evt.paper_id, evt.paragraph);
          }
        } else if (evt.type === "reasoning_start") {
          assistantShell.setReasoningMeta(evt);
        } else if (evt.type === "thinking_delta") {
          assistantShell.appendThinking(evt.text);
        } else if (evt.type === "reasoning_done") {
          assistantShell.markReasoningDone(evt.elapsed);
        } else if (evt.type === "delta") {
          assistantShell.appendDelta(evt.text);
          if (isViewingThisThread()) {
            scrollChatToBottom(false);
          }
        } else if (evt.type === "aborted") {
          session.isFinished = true;
          if (evt.message) {
            session.doneMessage = evt.message;
            assistantShell.finalize(evt.message);
            if (isViewingThisThread() && state.currentThread) {
              state.currentThread.messages = state.currentThread.messages || [];
              if (!state.currentThread.messages.some((m) => m.id === evt.message.id)) {
                state.currentThread.messages.push(evt.message);
              }
            }
          } else {
            assistantShell.markStopped();
          }
        } else if (evt.type === "error") {
          session.isFinished = true;
          assistantShell.markStopped();
          assistantShell.setMarkdown(`**오류:** ${evt.message}`);
        } else if (evt.type === "done" && evt.message) {
          session.isFinished = true;
          session.doneMessage = evt.message;
          assistantShell.finalize(evt.message);
          if (isViewingThisThread() && state.currentThread) {
            state.currentThread.messages = state.currentThread.messages || [];
            if (!state.currentThread.messages.some((m) => m.id === evt.message.id)) {
              state.currentThread.messages.push(evt.message);
            }
            scrollChatToBottom(false);
          } else {
            const bgTitle =
              state.threads.find((t) => t.id === streamThreadId)?.title || "백그라운드 스레드";
            showToast(`'${bgTitle.slice(0, 28)}' 답변 생성이 완료되었습니다.`);
          }
        }
      }
    }

    if (isViewingThisThread()) {
      const thResp = await fetch(`/api/threads/${streamThreadId}`);
      if (thResp.ok && isViewingThisThread()) {
        const fresh = await thResp.json();
        state.currentThread = fresh;
        syncHeaderThreadDisplay(fresh);
        renderSideCards(fresh);
      }
    }

    // Web-mode fallback to pick up background AI title refinement ~3s after turn 1
    if (isFirstTurnOfNewThread && !window.scholinarDesktop && !session.explicitlyStopped) {
      setTimeout(async () => {
        await refreshThreadsListFromServer();
        if (state.currentThread?.id === streamThreadId && !state.currentThread.title_locked) {
          const matched = state.threads.find((t) => t.id === streamThreadId);
          if (matched && matched.title !== state.currentThread.title) {
            state.currentThread.title = matched.title;
            syncHeaderThreadDisplay(state.currentThread);
          }
        }
        renderThreadHistoryList();
        if (state.activeView === "threads_hub") renderThreadsHub();
        if (state.activeView === "home") renderHomeViewExtras();
      }, 3200);
    }
  } catch (err) {
    session.isFinished = true;
    if (err.name === "AbortError" || session.explicitlyStopped) {
      assistantShell.markStopped();
    } else {
      assistantShell.markStopped();
      assistantShell.setMarkdown(`**응답 오류:** ${err.message}`);
    }
  } finally {
    session.isFinished = true;
    if (state.activeStreams.get(streamThreadId) === session) {
      state.activeStreams.delete(streamThreadId);
    }
    state.serverStreamingThreadIds.delete(streamThreadId);
    syncComposerStreamButtons();
    await refreshThreadsListFromServer();
    renderThreadHistoryList();
    if (state.activeView === "threads_hub") renderThreadsHub();
    if (state.activeView === "home") renderHomeViewExtras();
  }
}

// ---------- Delegated Clicks on Key Terms, Page Citations & Code Copy Buttons ----------
document.addEventListener("click", (e) => {
  const target = /** @type {HTMLElement | null} */ (e.target);
  if (!target) return;

  const codeCopyBtn = target.closest(".code-copy-btn");
  if (codeCopyBtn) {
    const pre = codeCopyBtn.closest("pre");
    const codeText = pre?.querySelector("code")?.textContent || "";
    if (codeText && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(codeText).then(() => {
        codeCopyBtn.textContent = "복사됨";
        codeCopyBtn.classList.add("copied");
        showToast("코드를 클립보드에 복사했습니다.");
        setTimeout(() => {
          codeCopyBtn.textContent = "복사";
          codeCopyBtn.classList.remove("copied");
        }, 1400);
      });
    }
    return;
  }

  const termBtn = target.closest("[data-key-term]");
  if (termBtn) {
    const term = termBtn.dataset.keyTerm;
    if (term) openTermExplanationDrawer(term);
    return;
  }

  const citeBtn = target.closest("[data-cite-page]");
  if (citeBtn) {
    sourceHoverTooltip?.classList.add("hidden");
    const pageNum = parseInt(citeBtn.dataset.citePage || "1", 10);
    const pid =
      pdfReader.activePaperId || state.currentThread?.active_paper_id;
    if (pid) {
      openPaperInRightPane(pid).then(() => {
        pdfReader.scrollToPage(pageNum);
      });
    }
  }
});

// ---------- Middle Concept / Key-Term Panel (term_drawer.png) ----------
async function openTermExplanationDrawer(term) {
  if (state.termAbortController) {
    state.termAbortController.abort();
  }
  state.termAbortController = new AbortController();

  termDrawerTitle.textContent = term;
  termDrawerContent.innerHTML = `<div class="inline-loading-dots" style="justify-content:flex-start;padding:8px 0;"><span></span><span></span><span></span></div>`;
  termFollowupsWrap.classList.add("hidden");
  termFollowupsList.innerHTML = "";
  lastTermPlainText = "";
  termDrawer.classList.remove("hidden");

  const pid = pdfReader.activePaperId || state.currentThread?.active_paper_id;
  let acc = "";
  let rafTerm = false;
  const flushTerm = () => {
    rafTerm = false;
    termDrawerContent.innerHTML = renderAcademicMarkdown(acc, { isStreaming: true });
  };

  try {
    const resp = await fetch("/api/term/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        term,
        paper_id: pid,
        provider: state.provider,
        model_family: state.modelFamily,
        think_level: state.thinkLevel,
      }),
      signal: state.termAbortController.signal,
    });

    if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split("\n\n");
      buf = parts.pop() || "";

      for (const chunk of parts) {
        const line = chunk.trim();
        if (!line.startsWith("data: ")) continue;
        let evt;
        try {
          evt = JSON.parse(line.slice(6));
        } catch {
          continue;
        }

        if (evt.type === "delta") {
          acc += evt.text;
          if (!rafTerm) {
            rafTerm = true;
            requestAnimationFrame(flushTerm);
          }
        } else if (evt.type === "error") {
          termDrawerContent.textContent = `오류: ${evt.message || "용어 해설 실패"}`;
        } else if (evt.type === "done") {
          const body = evt.body || acc;
          lastTermPlainText = stripMarkupForPlainPrompt(body);
          termDrawerContent.innerHTML = renderAcademicMarkdown(body, {
            isStreaming: false,
          });
          const fups = evt.followups || [];
          if (fups.length > 0) {
            termFollowupsWrap.classList.remove("hidden");
            termFollowupsList.innerHTML = "";
            fups.forEach((q) => {
              const btn = document.createElement("button");
              btn.type = "button";
              btn.className = "followup-card-btn";
              btn.innerHTML = renderFollowupLabelHtml(q);
              btn.addEventListener("click", () => {
                sendChatMessage({
                  message: stripMarkupForPlainPrompt(q),
                  skill: "qa",
                });
              });
              termFollowupsList.appendChild(btn);
            });
          }
        }
      }
    }
  } catch (err) {
    if (err.name !== "AbortError") {
      termDrawerContent.textContent = `용어 해설 오류: ${err.message}`;
    }
  }
}

document.getElementById("btnCloseTermDrawer")?.addEventListener("click", () => {
  if (state.termAbortController) state.termAbortController.abort();
  termDrawer.classList.add("hidden");
});

document.getElementById("btnTermSpeak")?.addEventListener("click", () => {
  if (lastTermPlainText) speakText(lastTermPlainText);
});

// ---------- PDF Upload & Import ----------
async function handleIngestedPapersInActiveContext(papers = []) {
  if (!papers || papers.length === 0) return;
  for (const p of papers) {
    if (!state.libraryPapers.some((x) => x.id === p.id)) {
      state.libraryPapers.unshift(p);
    }
  }
  const last = papers[papers.length - 1];

  if (state.currentThread) {
    const thResp = await fetch(`/api/threads/${state.currentThread.id}`);
    if (thResp.ok) {
      state.currentThread = await thResp.json();
      syncHeaderThreadDisplay(state.currentThread);
      renderSideCards(state.currentThread);
      if ((state.currentThread.messages || []).length === 0) {
        renderMessages(state.currentThread);
      }
    }
    await refreshThreadsListFromServer();
    renderThreadHistoryList();
    syncComposerPaperUiState();
    showToast(`'${(last.title || last.filename).slice(0, 34)}' 논문이 스레드에 첨부되었습니다.`);
    return;
  }

  // On Home or Threads Hub: stage paper(s) cleanly in Home draft composer without creating an empty thread
  if (state.activeView === "threads_hub") {
    await enterHomeDraftView({ keepDraftPapers: true });
  }
  for (const p of papers) {
    if (!state.draftPapers.some((x) => x.id === p.id)) {
      state.draftPapers.push(p);
    }
  }
  syncComposerPaperUiState();
  renderComposerContextBar();
  renderHomeViewExtras();
  chatInput?.focus();
  showToast(`'${(last.title || last.filename).slice(0, 34)}' 논문이 첨부되었습니다. 질문하거나 원문을 열어보세요.`);
}

async function handlePdfFilesUpload(fileList) {
  const files = Array.from(fileList || []).filter(
    (f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf")
  );
  if (!files.length) {
    showToast("PDF 파일을 선택해 주세요.");
    return;
  }

  showToast(`논문 분석 중: ${files[0].name}...`);
  const uploaded = [];

  for (const file of files) {
    const fd = new FormData();
    fd.append("file", file);
    if (state.currentThread?.id) {
      fd.append("thread_id", state.currentThread.id);
    }

    const resp = await fetch("/api/papers/upload", {
      method: "POST",
      body: fd,
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      showToast(err.detail || "PDF 업로드에 실패했습니다.");
      continue;
    }
    uploaded.push(await resp.json());
  }

  if (uploaded.length > 0) {
    await handleIngestedPapersInActiveContext(uploaded);
  }
}

async function attachPaperToCurrentThread(paper) {
  if (!paper) return;

  if (!state.currentThread) {
    await ensureThreadCreated({
      initialTitle: formatCleanPaperTitleForThread(paper),
      activePaperId: paper.id,
      paperIds: [paper.id],
      titleSource: "paper",
    });
    if (state.currentThread) {
      renderMessages(state.currentThread);
    }
    await openPaperInRightPane(paper.id);
    return;
  }

  const shouldUpdateTitle =
    !state.currentThread.title_locked &&
    isDefaultThreadTitleClient(state.currentThread.title);
  const resp = await fetch(`/api/threads/${state.currentThread.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      active_paper_id: paper.id,
      add_paper_id: paper.id,
      ...(shouldUpdateTitle
        ? {
            title: formatCleanPaperTitleForThread(paper),
            title_source: "paper",
          }
        : {}),
    }),
  });
  if (resp.ok) {
    state.currentThread = await resp.json();
    syncHeaderThreadDisplay(state.currentThread);
    renderSideCards(state.currentThread);
    if ((state.currentThread.messages || []).length === 0) {
      renderMessages(state.currentThread);
    }
    await refreshThreadsListFromServer();
    renderThreadHistoryList();
  }
  await openPaperInRightPane(paper.id);
}

// ---------- Artifacts: Save as Document & Mindmap ----------
async function saveAnswerAsDocument(markdownContent, paper) {
  if (!state.currentThread) return;
  const targetThreadId = state.currentThread.id;
  const title = paper
    ? `${paper.title.slice(0, 28)} — 독해 노트`
    : "논문 독해 노트";
  const resp = await fetch(
    `/api/threads/${targetThreadId}/artifacts/document`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        content: stripMarkupForPlainPrompt(markdownContent),
        paper_id: paper?.id || null,
      }),
    }
  );
  if (resp.ok) {
    const art = await resp.json();
    if (state.currentThread?.id === targetThreadId) {
      state.currentThread.artifacts = [art, ...(state.currentThread.artifacts || [])];
      renderSideCards(state.currentThread);
      openArtifactViewerModal(art);
    }
    await refreshThreadsListFromServer();
    if (state.activeView === "threads_hub") renderThreadsHub();
    showToast("답변을 새 문서(결과물)로 저장했습니다.");
  }
}

async function createAnswerMindmap(markdownContent, paper) {
  if (!state.currentThread) return;
  const targetThreadId = state.currentThread.id;
  showToast("답변을 바탕으로 마인드맵을 생성하고 있습니다...");
  const title = paper
    ? `${paper.title.slice(0, 26)} 마인드맵`
    : "논문 핵심 마인드맵";
  const resp = await fetch(
    `/api/threads/${targetThreadId}/artifacts/mindmap`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        source_markdown: stripMarkupForPlainPrompt(markdownContent),
        paper_id: paper?.id || null,
        provider: state.provider,
        model_family: state.modelFamily,
        think_level: "low",
      }),
    }
  );
  if (resp.ok) {
    const art = await resp.json();
    if (state.currentThread?.id === targetThreadId) {
      state.currentThread.artifacts = [art, ...(state.currentThread.artifacts || [])];
      renderSideCards(state.currentThread);
      openArtifactViewerModal(art);
    } else {
      showToast("백그라운드 스레드의 마인드맵 생성이 완료되었습니다.");
    }
    await refreshThreadsListFromServer();
    if (state.activeView === "threads_hub") renderThreadsHub();
  } else {
    showToast("마인드맵 생성에 실패했습니다.");
  }
}

function openArtifactViewerModal(artifact) {
  const modal = document.getElementById("artifactModal");
  const titleEl = document.getElementById("artifactModalTitle");
  const bodyEl = document.getElementById("artifactModalBody");
  if (!modal || !bodyEl) return;

  titleEl.textContent = artifact.title;

  if (artifact.kind === "mindmap") {
    let tree = {};
    try {
      tree = JSON.parse(artifact.content);
    } catch {}
    const svgMarkup = renderMindmapSvg(tree);
    bodyEl.innerHTML = `<div class="mindmap-svg-wrap">${svgMarkup}</div>`;
    state.activeArtifactForDownload = {
      filename: `${artifact.title}.svg`,
      mime: "image/svg+xml",
      data: svgMarkup,
    };
  } else {
    bodyEl.innerHTML = `<div class="msg-prose" style="padding:10px 6px;">${renderAcademicMarkdown(
      artifact.content
    )}</div>`;
    state.activeArtifactForDownload = {
      filename: `${artifact.title}.md`,
      mime: "text/markdown",
      data: artifact.content,
    };
  }

  modal.classList.remove("hidden");
}

document.getElementById("btnCopyArtifact")?.addEventListener("click", () => {
  const item = state.activeArtifactForDownload;
  if (!item?.data) return;
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(item.data).then(() => {
      showToast("결과물 내용을 클립보드에 복사했습니다.");
    });
  }
});

document.getElementById("btnDownloadArtifact")?.addEventListener("click", async () => {
  const item = state.activeArtifactForDownload;
  if (!item) return;
  if (window.scholinarDesktop?.saveArtifactFile) {
    const res = await window.scholinarDesktop.saveArtifactFile({
      defaultFilename: item.filename,
      content: item.data,
    });
    if (res?.saved) {
      showToast(`저장 완료: ${res.filePath}`);
    }
    return;
  }
  const blob = new Blob([item.data], { type: item.mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = item.filename;
  a.click();
  URL.revokeObjectURL(url);
});

document.getElementById("btnCloseArtifactModal")?.addEventListener("click", () => {
  document.getElementById("artifactModal")?.classList.add("hidden");
});

// ---------- Library & arXiv Import Modal ----------
async function openLibraryModal(focusUrlInput = false) {
  const modal = document.getElementById("libraryModal");
  const listEl = document.getElementById("libraryListContainer");
  modal?.classList.remove("hidden");

  const resp = await fetch("/api/papers");
  if (resp.ok) {
    state.libraryPapers = await resp.json();
  }

  if (!state.libraryPapers.length) {
    listEl.innerHTML = `<p class="empty-hint">저장된 논문이 없습니다. 로컬 PDF를 열거나 arXiv 번호를 입력해 보세요.</p>`;
  } else {
    listEl.innerHTML = "";
    state.libraryPapers.forEach((p) => {
      const item = document.createElement("div");
      item.className = "library-paper-item";
      item.innerHTML = `
        <div class="lib-paper-left">
          <span class="pdf-badge-icon">PDF</span>
          <div class="lib-paper-meta">
            <strong>${escapeHtml(p.title)}</strong>
            <span>${p.authors ? escapeHtml(p.authors.slice(0, 68)) + " · " : ""}${p.page_count}페이지</span>
          </div>
        </div>
        <div class="lib-paper-actions">
          <button type="button" class="primary-olive-btn" data-lib-open="1" style="height:31px;padding:0 13px;font-size:12px;">열기</button>
          <button type="button" class="secondary-btn danger-outline" data-lib-del="1" style="height:31px;padding:0 10px;font-size:12px;" title="도서관에서 삭제">삭제</button>
        </div>
      `;
      item.addEventListener("click", async (e) => {
        if (e.target.closest("[data-lib-del]")) return;
        modal?.classList.add("hidden");
        await attachPaperToCurrentThread(p);
      });
      item.querySelector("[data-lib-del]")?.addEventListener("click", async (e) => {
        e.stopPropagation();
        const delResp = await fetch(`/api/papers/${p.id}`, { method: "DELETE" });
        if (delResp.ok) {
          state.libraryPapers = state.libraryPapers.filter((x) => x.id !== p.id);
          if (pdfReader.openTabs.some((t) => t.id === p.id)) {
            pdfReader.closeTab(p.id);
          }
          if (state.currentThread) {
            const thResp = await fetch(`/api/threads/${state.currentThread.id}`);
            if (thResp.ok) {
              state.currentThread = await thResp.json();
              renderSideCards(state.currentThread);
            }
          }
          showToast("도서관에서 논문을 삭제했습니다.");
          openLibraryModal(false);
        }
      });
      listEl.appendChild(item);
    });
  }

  if (focusUrlInput) {
    document.getElementById("arxivUrlInput")?.focus();
  }
}

document.getElementById("btnConfirmImportUrl")?.addEventListener("click", async () => {
  const inp = document.getElementById("arxivUrlInput");
  const val = inp?.value.trim();
  if (!val) return;
  showToast(`원문 다운로드 및 레이아웃 분석 중: ${val}...`);
  const resp = await fetch("/api/papers/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      identifier: val,
      thread_id: state.currentThread?.id || null,
    }),
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    showToast(err.detail || "논문 불러오기에 실패했습니다.");
    return;
  }
  const paper = await resp.json();
  inp.value = "";
  document.getElementById("libraryModal")?.classList.add("hidden");
  if (!state.libraryPapers.some((x) => x.id === paper.id)) {
    state.libraryPapers.unshift(paper);
  }
  await attachPaperToCurrentThread(paper);
  showToast(`'${paper.title.slice(0, 32)}' 논문을 불러왔습니다.`);
});

// ---------- Comment Modal ----------
function openCommentModal(selState) {
  state.pendingCommentSelection = selState;
  const modal = document.getElementById("commentModal");
  document.getElementById("commentQuotePreview").textContent = selState.text;
  document.getElementById("commentNoteInput").value = "";
  modal?.classList.remove("hidden");
  document.getElementById("commentNoteInput")?.focus();
}

document.querySelectorAll(".color-dot").forEach((dot) => {
  dot.addEventListener("click", () => {
    document.querySelectorAll(".color-dot").forEach((d) => d.classList.remove("active"));
    dot.classList.add("active");
    state.selectedHighlightColor = dot.dataset.hlColor || "#fff176";
  });
});

document.getElementById("btnSaveComment")?.addEventListener("click", async () => {
  const sel = state.pendingCommentSelection;
  if (!sel) return;
  const note = document.getElementById("commentNoteInput").value.trim();
  await pdfReader.createAnnotation({
    page_number: sel.pageNumber,
    kind: note ? "comment" : "highlight",
    color: state.selectedHighlightColor,
    selected_text: sel.text,
    note,
    rects: sel.rects,
  });
  document.getElementById("commentModal")?.classList.add("hidden");
  state.pendingCommentSelection = null;
  window.getSelection()?.removeAllRanges();
  showToast("주석이 저장되었습니다.");
});

document.getElementById("btnCloseCommentModal")?.addEventListener("click", () => {
  document.getElementById("commentModal")?.classList.add("hidden");
});

// ---------- Thread History List, Context Menu, Rename, Pin & Delete ----------

function closeThreadActionPopover() {
  threadActionPopover?.classList.add("hidden");
  if (state.activeThreadMenuCtx?.anchorEl) {
    state.activeThreadMenuCtx.anchorEl.classList.remove("menu-open");
  }
  document
    .querySelectorAll(".menu-open")
    .forEach((b) => b.classList.remove("menu-open"));
  state.activeThreadMenuCtx = null;
}

function openThreadActionPopover({ thread, anchorEl, source, rowEl = null }) {
  if (!thread || !anchorEl || !threadActionPopover) return;

  if (
    state.activeThreadMenuCtx?.threadId === thread.id &&
    state.activeThreadMenuCtx?.anchorEl === anchorEl &&
    !threadActionPopover.classList.contains("hidden")
  ) {
    closeThreadActionPopover();
    return;
  }

  closeThreadActionPopover();
  railMorePopover?.classList.add("hidden");
  document.getElementById("skillsDropdown")?.classList.add("hidden");

  state.activeThreadMenuCtx = {
    threadId: thread.id,
    source,
    anchorEl,
    rowEl,
  };
  anchorEl.classList.add("menu-open");

  if (threadPopPinLabel) {
    threadPopPinLabel.textContent = thread.pinned ? "상단 고정 해제" : "상단 고정";
  }

  threadActionPopover.classList.remove("hidden");
  const rect = anchorEl.getBoundingClientRect();
  const popW = 170;
  const popH = 122;
  const left = Math.min(window.innerWidth - popW - 10, Math.max(8, rect.left));
  const top =
    rect.bottom + popH + 12 > window.innerHeight
      ? Math.max(8, rect.top - popH - 6)
      : rect.bottom + 5;
  threadActionPopover.style.left = `${left}px`;
  threadActionPopover.style.top = `${top}px`;
}

async function renameThreadById(threadId, nextTitleRaw) {
  const next = String(nextTitleRaw || "").trim();
  if (!threadId || !next) return false;

  const resp = await fetch(`/api/threads/${threadId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      title: next,
      title_locked: true,
      title_source: "user",
      touch: false,
    }),
  });
  if (!resp.ok) {
    showToast("스레드 제목 변경에 실패했습니다.");
    return false;
  }
  const updated = await resp.json();
  if (state.currentThread?.id === threadId) {
    state.currentThread = updated;
    syncHeaderThreadDisplay(updated);
  }
  await refreshThreadsListFromServer();
  renderThreadHistoryList();
  if (state.activeView === "threads_hub") renderThreadsHub();
  if (state.activeView === "home") renderHomeViewExtras();
  return true;
}

async function togglePinThreadById(threadId) {
  const target =
    state.threads.find((t) => t.id === threadId) ||
    (state.currentThread?.id === threadId ? state.currentThread : null);
  if (!target) return;
  const nextPinned = !Boolean(target.pinned);

  const resp = await fetch(`/api/threads/${threadId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      pinned: nextPinned,
      touch: false,
    }),
  });
  if (!resp.ok) return;
  const updated = await resp.json();
  if (state.currentThread?.id === threadId) {
    state.currentThread = updated;
    syncHeaderThreadDisplay(updated);
  }
  await refreshThreadsListFromServer();
  renderThreadHistoryList();
  if (state.activeView === "threads_hub") renderThreadsHub();
  showToast(nextPinned ? "스레드를 상단에 고정했습니다." : "상단 고정을 해제했습니다.");
}

function closeDeleteThreadModal() {
  state.pendingDeleteThreadId = null;
  deleteThreadModal?.classList.add("hidden");
}

function promptDeleteThreadById(threadId) {
  const target =
    state.threads.find((t) => t.id === threadId) ||
    (state.currentThread?.id === threadId ? state.currentThread : null);
  if (!target || !deleteThreadModal) return;

  state.pendingDeleteThreadId = threadId;
  if (deleteThreadDesc) {
    deleteThreadDesc.textContent = `'${target.title || "새 스레드"}' 스레드를 삭제합니다.`;
  }
  deleteThreadModal.classList.remove("hidden");
  document.getElementById("btnConfirmDeleteThread")?.focus();
}

async function confirmPendingThreadDelete() {
  const tid = state.pendingDeleteThreadId;
  closeDeleteThreadModal();
  if (!tid) return;

  if (isThreadStreaming(tid)) {
    const session = state.activeStreams.get(tid);
    if (session) {
      session.explicitlyStopped = true;
      session.abortController.abort();
      state.activeStreams.delete(tid);
    }
    state.serverStreamingThreadIds.delete(tid);
  }

  await fetch(`/api/threads/${tid}`, { method: "DELETE" });
  await refreshThreadsListFromServer();

  if (state.currentThread?.id === tid) {
    await enterHomeDraftView();
  } else {
    renderThreadHistoryList();
    if (state.activeView === "threads_hub") renderThreadsHub();
    if (state.activeView === "home") renderHomeViewExtras();
  }
  showToast("스레드를 삭제했습니다.");
}

document
  .getElementById("btnCloseDeleteThreadModal")
  ?.addEventListener("click", () => closeDeleteThreadModal());
document
  .getElementById("btnCancelDeleteThread")
  ?.addEventListener("click", () => closeDeleteThreadModal());
document
  .getElementById("btnConfirmDeleteThread")
  ?.addEventListener("click", () => confirmPendingThreadDelete());

function startInlineRenameOnRowElement(titleSpanEl, threadObj) {
  if (!titleSpanEl || !threadObj || titleSpanEl.querySelector("input")) return;
  const prevTitle = threadObj.title || "새 스레드";
  const input = document.createElement("input");
  input.type = "text";
  input.value = prevTitle;
  input.className = "thread-inline-rename-input";

  let committed = false;
  const finish = async (save) => {
    if (committed) return;
    committed = true;
    const next = input.value.trim();
    if (save && next && next !== prevTitle) {
      titleSpanEl.textContent = next;
      const ok = await renameThreadById(threadObj.id, next);
      if (!ok && titleSpanEl.isConnected) {
        titleSpanEl.textContent = prevTitle;
      }
      return;
    }
    titleSpanEl.textContent = prevTitle;
  };

  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("dblclick", (e) => e.stopPropagation());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    }
  });
  input.addEventListener("blur", () => {
    if (committed || !input.isConnected) return;
    finish(true);
  });

  titleSpanEl.textContent = "";
  titleSpanEl.appendChild(input);
  input.focus();
  input.select();
}

function startHeaderThreadTitleRename() {
  const currentThread = /** @type {any} */ (state.currentThread);
  if (!currentThread || !threadTitleEl || threadTitleWrap?.querySelector("input")) return;
  const prevTitle = currentThread.title || "새 스레드";
  const threadId = currentThread.id;
  const input = document.createElement("input");
  input.type = "text";
  input.value = prevTitle;
  input.className = "thread-inline-rename-input";
  input.style.cssText = "min-width:210px;height:27px;font-size:13.3px;font-weight:600;";

  let committed = false;
  const finish = async (save) => {
    if (committed) return;
    committed = true;
    const next = input.value.trim();
    if (save && next && next !== prevTitle) {
      threadTitleEl.textContent = next;
      const ok = await renameThreadById(threadId, next);
      if (!ok && state.currentThread?.id === threadId) {
        threadTitleEl.textContent = prevTitle;
      }
      return;
    }
    threadTitleEl.textContent = prevTitle;
  };

  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    }
  });
  input.addEventListener("blur", () => {
    if (committed || !input.isConnected) return;
    finish(true);
  });

  threadTitleEl.textContent = "";
  threadTitleEl.appendChild(input);
  input.focus();
  input.select();
}

threadActionPopover?.querySelectorAll("[data-thread-act]").forEach((btn) => {
  btn.addEventListener("click", async (e) => {
    e.stopPropagation();
    const act = btn.getAttribute("data-thread-act");
    const ctx = state.activeThreadMenuCtx;
    closeThreadActionPopover();
    if (!ctx?.threadId) return;

    const th =
      state.threads.find((t) => t.id === ctx.threadId) ||
      (state.currentThread?.id === ctx.threadId ? state.currentThread : null);
    if (!th) return;

    if (act === "rename") {
      if (ctx.source === "header") {
        startHeaderThreadTitleRename();
      } else if (ctx.source === "hub" && ctx.rowEl) {
        startInlineRenameOnRowElement(ctx.rowEl.querySelector(".hub-card-title"), th);
      } else if (ctx.rowEl) {
        startInlineRenameOnRowElement(ctx.rowEl.querySelector(".thread-item-title"), th);
      }
    } else if (act === "pin") {
      await togglePinThreadById(th.id);
    } else if (act === "delete") {
      promptDeleteThreadById(th.id);
    }
  });
});

document.addEventListener("click", (e) => {
  const t = /** @type {HTMLElement | null} */ (e.target);
  if (
    t &&
    !threadActionPopover?.contains(t) &&
    !t.closest(".thread-more-btn") &&
    !t.closest(".hub-card-more-btn") &&
    !t.closest("#btnHeaderThreadMore")
  ) {
    closeThreadActionPopover();
  }
});

function renderThreadHistoryList() {
  const container = document.getElementById("threadListContainer");
  if (!container) return;
  syncThreadCountBadges();

  const activeRowInput = container.querySelector(".thread-inline-rename-input");
  if (activeRowInput && document.activeElement === activeRowInput) {
    activeRowInput.addEventListener("blur", () => renderThreadHistoryList(), { once: true });
    return;
  }

  container.innerHTML = "";

  const filtered = filterThreadsByQuery(state.threads, state.sidebarSearchQuery, "all");

  if (state.threads.length === 0) {
    container.innerHTML = `<div class="sidebar-empty-threads">첫 질문을 보내면 스레드가<br/>여기에 자동 저장됩니다</div>`;
    return;
  }

  if (filtered.length === 0) {
    container.innerHTML = `<div class="sidebar-empty-threads">일치하는 스레드가 없습니다</div>`;
    return;
  }

  const groups = groupThreadsByDateAndPin(filtered);
  const pinSvg = `<span class="thread-pin-icon" title="고정됨"><svg viewBox="0 0 16 16" width="11.5" height="11.5" fill="currentColor"><path d="m9.8 2.2 4 4-1.4.5-2.2 2.2.4 2.3-1.1 1.1-2.4-2.4-3.4 3.4-.8-.8 3.4-3.4-2.4-2.4 1.1-1.1 2.3.4 2.2-2.2.5-1.4Z"/></svg></span>`;
  const dotsSvg = `<svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="currentColor"><circle cx="3.5" cy="8" r="1.15"/><circle cx="8" cy="8" r="1.15"/><circle cx="12.5" cy="8" r="1.15"/></svg>`;

  for (const grp of groups) {
    const hdr = document.createElement("div");
    hdr.className = "sidebar-group-header";
    hdr.textContent = grp.label;
    container.appendChild(hdr);

    for (const th of grp.items) {
      const streaming = isThreadStreaming(th.id);
      const row = document.createElement("div");
      row.className = `thread-item ${
        state.activeView === "thread" && state.currentThread?.id === th.id ? "active" : ""
      } ${streaming ? "is-streaming" : ""}`;
      row.dataset.sidebarThreadId = th.id;
      const displayTitle = th.title || "새 스레드";
      const tooltipParts = [displayTitle];
      if (streaming) tooltipParts.push("상태: AI 답변 생성 중");
      if (th.primary_paper_title) tooltipParts.push(`논문: ${th.primary_paper_title}`);
      row.title = tooltipParts.join("\n");

      row.innerHTML = `
        ${th.pinned ? pinSvg : ""}
        ${streaming ? `<span class="thread-stream-dot" title="AI 답변 생성 중"></span>` : ""}
        <span class="thread-item-title">${escapeHtml(displayTitle)}</span>
        <button type="button" class="thread-more-btn" title="스레드 옵션">${dotsSvg}</button>
      `;

      row.addEventListener("click", async (e) => {
        if (e.target.closest(".thread-more-btn") || e.target.closest("input")) return;
        await loadThread(th.id);
      });

      const titleSpan = row.querySelector(".thread-item-title");
      titleSpan?.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        startInlineRenameOnRowElement(titleSpan, th);
      });

      const moreBtn = row.querySelector(".thread-more-btn");
      moreBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        openThreadActionPopover({
          thread: th,
          anchorEl: /** @type {HTMLElement} */ (moreBtn),
          source: "sidebar",
          rowEl: row,
        });
      });

      container.appendChild(row);
    }
  }
}

// Sidebar & Hub Search / Filter Event Bindings
sidebarThreadSearchInput?.addEventListener("input", () => {
  state.sidebarSearchQuery = sidebarThreadSearchInput.value;
  btnClearSidebarSearch?.classList.toggle("hidden", !state.sidebarSearchQuery);
  renderThreadHistoryList();
});

btnClearSidebarSearch?.addEventListener("click", () => {
  if (!sidebarThreadSearchInput) return;
  sidebarThreadSearchInput.value = "";
  state.sidebarSearchQuery = "";
  btnClearSidebarSearch.classList.add("hidden");
  renderThreadHistoryList();
  sidebarThreadSearchInput.focus();
});

hubThreadSearchInput?.addEventListener("input", () => {
  state.hubSearchQuery = hubThreadSearchInput.value;
  btnClearHubSearch?.classList.toggle("hidden", !state.hubSearchQuery);
  renderThreadsHub();
});

btnClearHubSearch?.addEventListener("click", () => {
  if (!hubThreadSearchInput) return;
  hubThreadSearchInput.value = "";
  state.hubSearchQuery = "";
  btnClearHubSearch.classList.add("hidden");
  renderThreadsHub();
  hubThreadSearchInput.focus();
});

document.querySelectorAll("[data-hub-filter]").forEach((pill) => {
  pill.addEventListener("click", () => {
    state.hubFilter = pill.getAttribute("data-hub-filter") || "all";
    document.querySelectorAll("[data-hub-filter]").forEach((p) => {
      p.classList.toggle("active", p === pill);
    });
    renderThreadsHub();
  });
});

// ---------- UI Event Bindings ----------
document.getElementById("btnNewThread")?.addEventListener("click", async () => {
  await enterHomeDraftView();
});

document.getElementById("btnHubNewThread")?.addEventListener("click", async () => {
  await enterHomeDraftView();
});

document.getElementById("btnHomeOpenPdf")?.addEventListener("click", () => {
  triggerNativeOrWebPdfOpen();
});

document.getElementById("btnHomeImportArxiv")?.addEventListener("click", () => {
  openLibraryModal(true);
});

document.getElementById("btnHomeOpenLibrary")?.addEventListener("click", () => {
  openLibraryModal(false);
});

threadTitleWrap?.addEventListener("click", (e) => {
  if (e.target.closest("input") || e.target.closest("#btnEditThreadTitle")) return;
  startHeaderThreadTitleRename();
});

document.getElementById("btnEditThreadTitle")?.addEventListener("mousedown", (e) => {
  // Prevent mousedown from blurring an already-mounted rename input before click runs
  if (threadTitleWrap?.querySelector("input")) {
    e.preventDefault();
  }
});

document.getElementById("btnEditThreadTitle")?.addEventListener("click", (e) => {
  e.stopPropagation();
  const mountedInput = /** @type {HTMLInputElement | null} */ (
    threadTitleWrap?.querySelector("input")
  );
  if (mountedInput) {
    mountedInput.blur();
    return;
  }
  startHeaderThreadTitleRename();
});

window.addEventListener("resize", () => closeThreadActionPopover());
document.getElementById("threadListContainer")?.addEventListener("scroll", () => {
  closeThreadActionPopover();
});
chatScrollArea?.addEventListener("scroll", () => {
  if (threadActionPopover && !threadActionPopover.classList.contains("hidden")) {
    closeThreadActionPopover();
  }
});

btnHeaderPinBadge?.addEventListener("click", () => {
  if (state.currentThread?.id) {
    togglePinThreadById(state.currentThread.id);
  }
});

document.getElementById("btnHeaderThreadMore")?.addEventListener("click", (e) => {
  e.stopPropagation();
  if (!state.currentThread) return;
  openThreadActionPopover({
    thread: state.currentThread,
    anchorEl: /** @type {HTMLElement} */ (e.currentTarget),
    source: "header",
  });
});

btnToggleArtifactsCompact?.addEventListener("click", () => {
  threadSideCards.classList.toggle("floating-open");
});

document.getElementById("btnQuickNewNote")?.addEventListener("click", () => {
  const activePid = pdfReader.activePaperId || state.currentThread?.active_paper_id || null;
  saveAnswerAsDocument(
    "### 독해 연구 노트\n논문을 읽으며 정리한 핵심 논점과 아이디어를 기록해 보세요.",
    state.libraryPapers.find((p) => p.id === activePid) ||
      (state.currentThread?.papers || []).find((p) => p.id === activePid)
  );
});

async function triggerNativeOrWebPdfOpen() {
  if (window.scholinarDesktop?.pickAndIngestPdfs) {
    const papers = await window.scholinarDesktop.pickAndIngestPdfs(
      state.currentThread?.id || null
    );
    if (papers && papers.length > 0) {
      await handleIngestedPapersInActiveContext(papers);
    }
    return;
  }
  pdfFileInput.click();
}

document.getElementById("btnUploadPdf")?.addEventListener("click", () => triggerNativeOrWebPdfOpen());
document.getElementById("btnAddSourceCard")?.addEventListener("click", () => triggerNativeOrWebPdfOpen());
document.getElementById("btnPdfTabAdd")?.addEventListener("click", () => openLibraryModal(false));
document.getElementById("btnModalUploadTrigger")?.addEventListener("click", () => {
  document.getElementById("libraryModal")?.classList.add("hidden");
  triggerNativeOrWebPdfOpen();
});

pdfFileInput?.addEventListener("change", async () => {
  if (pdfFileInput.files?.length) {
    await handlePdfFilesUpload(pdfFileInput.files);
    pdfFileInput.value = "";
  }
});

btnOpenLibrary?.addEventListener("click", () => openLibraryModal(false));
document.getElementById("btnOpenLibraryRail")?.addEventListener("click", () => openLibraryModal(false));
document.getElementById("btnCloseLibraryModal")?.addEventListener("click", () => {
  document.getElementById("libraryModal")?.classList.add("hidden");
});

// ---------- Skills Popover & Slash `/` Command Trigger ----------
const skillsDropdown = document.getElementById("skillsDropdown");
let skillKbIdx = 0;

function getVisibleSkillItems() {
  return Array.from(skillsDropdown?.querySelectorAll(".popover-item") || []).filter(
    (el) => !el.classList.contains("hidden")
  );
}

function filterSkillItems(query = "") {
  const q = query.trim().toLowerCase();
  const all = Array.from(skillsDropdown?.querySelectorAll(".popover-item") || []);
  all.forEach((el) => {
    const txt = (el.textContent || "").toLowerCase();
    const sk = (el.dataset.skillSelect || "").toLowerCase();
    const match = !q || txt.includes(q) || sk.includes(q);
    el.classList.toggle("hidden", !match);
  });
  skillKbIdx = 0;
  updateSkillKeyboardHighlight();
}

function updateSkillKeyboardHighlight() {
  const all = Array.from(skillsDropdown?.querySelectorAll(".popover-item") || []);
  all.forEach((el) => el.classList.remove("kb-active"));
  const visible = getVisibleSkillItems();
  if (visible.length) {
    skillKbIdx = Math.max(0, Math.min(skillKbIdx, visible.length - 1));
    visible[skillKbIdx].classList.add("kb-active");
  }
}

document.getElementById("btnSkillsMenu")?.addEventListener("click", (e) => {
  e.stopPropagation();
  closeThreadActionPopover();
  railMorePopover?.classList.add("hidden");
  const willOpen = skillsDropdown?.classList.contains("hidden");
  skillsDropdown?.classList.toggle("hidden");
  if (willOpen) filterSkillItems("");
});

document.addEventListener("click", (e) => {
  if (!skillsDropdown?.contains(e.target) && !e.target.closest("#btnSkillsMenu")) {
    skillsDropdown?.classList.add("hidden");
  }
});

document.querySelectorAll("[data-skill-select]").forEach((item) => {
  item.addEventListener("click", () => {
    skillsDropdown?.classList.add("hidden");
    if (chatInput.value.trim().startsWith("/")) {
      chatInput.value = "";
      chatInput.style.height = "auto";
    }
    filterSkillItems("");
    updateSendButtonVisual();
    const sk = item.dataset.skillSelect || "auto";
    const pr = item.dataset.prompt || "";
    sendChatMessage({ message: pr, skill: sk });
  });
});

document.querySelectorAll("[data-quick-skill]").forEach((pill) => {
  pill.addEventListener("click", () => {
    const sk = pill.dataset.quickSkill || "auto";
    const pr = pill.dataset.quickPrompt || "";
    sendChatMessage({ message: pr, skill: sk });
  });
});

// Auto-resize composer textarea + `/` slash menu real-time filter + adaptive send circle
chatInput?.addEventListener("input", () => {
  updateSendButtonVisual();
  chatInput.style.height = "auto";
  chatInput.style.height = `${Math.min(148, chatInput.scrollHeight)}px`;

  if (chatInput.value.startsWith("/") && !chatInput.value.includes("\n")) {
    const query = chatInput.value.slice(1);
    skillsDropdown?.classList.remove("hidden");
    filterSkillItems(query);
  } else {
    skillsDropdown?.classList.add("hidden");
  }
});

btnSendChat?.addEventListener("click", () => sendChatMessage());
btnStopStream?.addEventListener("click", () => {
  if (state.currentThread?.id) {
    stopThreadStream(state.currentThread.id);
  }
});

chatInput?.addEventListener("keydown", (e) => {
  const menuOpen = !skillsDropdown?.classList.contains("hidden");
  const visibleItems = getVisibleSkillItems();

  if (menuOpen && visibleItems.length) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      skillKbIdx = (skillKbIdx + 1) % visibleItems.length;
      updateSkillKeyboardHighlight();
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      skillKbIdx = (skillKbIdx - 1 + visibleItems.length) % visibleItems.length;
      updateSkillKeyboardHighlight();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && chatInput.value.startsWith("/")) {
      e.preventDefault();
      visibleItems[skillKbIdx]?.click();
      return;
    }
    if (e.key === "Escape") {
      skillsDropdown?.classList.add("hidden");
      return;
    }
  }

  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendChatMessage();
  }
});

// PDF Maximize & Annotations Sidebar toggles
document.getElementById("btnTogglePdfMaximize")?.addEventListener("click", () => {
  workspaceSplit.classList.toggle("pdf-maximized");
  setTimeout(() => {
    if (pdfReader.zoomSelect.value === "page-width") {
      pdfReader.pdfViewer.currentScaleValue = "page-width";
    }
  }, 80);
});

document.getElementById("btnToggleAnnotationsSidebar")?.addEventListener("click", (e) => {
  const sb = document.getElementById("annotationsSidebar");
  sb?.classList.toggle("hidden");
  e.currentTarget.classList.toggle("active", !sb?.classList.contains("hidden"));
});

document.getElementById("btnCloseAnnotationsSidebar")?.addEventListener("click", () => {
  document.getElementById("annotationsSidebar")?.classList.add("hidden");
  document.getElementById("btnToggleAnnotationsSidebar")?.classList.remove("active");
});

// Drag-Resizer between Chat Pane and PDF Pane
let isResizingSplit = false;
splitResizer?.addEventListener("mousedown", (e) => {
  isResizingSplit = true;
  workspaceSplit?.classList.add("is-resizing");
  splitResizer.classList.add("dragging");
  document.body.style.cursor = "col-resize";
  e.preventDefault();
});

document.addEventListener("mousemove", (e) => {
  if (!isResizingSplit) return;
  const sideW = linerSidebar?.offsetWidth || 52;
  const totalW = window.innerWidth - sideW;
  const relX = e.clientX - sideW;
  const pct = Math.max(26, Math.min(68, (relX / totalW) * 100));
  workspaceSplit.style.setProperty("--chat-pane-width", `${pct.toFixed(1)}%`);
});

document.addEventListener("mouseup", () => {
  if (isResizingSplit) {
    isResizingSplit = false;
    workspaceSplit?.classList.remove("is-resizing");
    splitResizer.classList.remove("dragging");
    document.body.style.cursor = "";
    if (pdfReader.zoomSelect.value === "page-width") {
      pdfReader.pdfViewer.currentScaleValue = "page-width";
    }
  }
});

// Global Drag & Drop PDF Anywhere
let dragDepth = 0;
const dropOverlay = document.getElementById("dropOverlay");

window.addEventListener("dragenter", (e) => {
  if (e.dataTransfer?.types?.includes("Files")) {
    dragDepth++;
    dropOverlay?.classList.remove("hidden");
  }
});

window.addEventListener("dragover", (e) => {
  if (e.dataTransfer?.types?.includes("Files")) {
    e.preventDefault();
  }
});

window.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    dropOverlay?.classList.add("hidden");
  }
});

window.addEventListener("drop", async (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropOverlay?.classList.add("hidden");
  if (e.dataTransfer?.files?.length) {
    if (window.scholinarDesktop?.ingestDroppedFiles) {
      showToast("논문 분석 중...");
      const papers = await window.scholinarDesktop.ingestDroppedFiles(
        Array.from(e.dataTransfer.files),
        state.currentThread?.id || null
      );
      if (papers && papers.length > 0) {
        await handleIngestedPapersInActiveContext(papers);
        return;
      }
    }
    await handlePdfFilesUpload(e.dataTransfer.files);
  }
});

// ---------- Comprehensive Liner Settings & AI Auth Modal ----------
const settingsModal = document.getElementById("settingsModal");
const panelProviderAgy = document.getElementById("panelProviderAgy");
const panelProviderApi = document.getElementById("panelProviderApi");
const settingsModelSelect = document.getElementById("settingsModelSelect");
const settingsThinkSelect = document.getElementById("settingsThinkSelect");
const agyStatusBadge = document.getElementById("agyStatusBadge");
const agyStatusDesc = document.getElementById("agyStatusDesc");
const agyUsageBox = document.getElementById("agyUsageBox");
const agyManualCodeBox = document.getElementById("agyManualCodeBox");
const agyAuthUrlDisplay = document.getElementById("agyAuthUrlDisplay");
const agyAuthCodeInput = document.getElementById("agyAuthCodeInput");
const agyCustomPathInput = document.getElementById("agyCustomPathInput");
const geminiApiKeyInput = document.getElementById("geminiApiKeyInput");
const geminiKeySavedHint = document.getElementById("geminiKeySavedHint");

const prefCitationStyle = document.getElementById("prefCitationStyle");
const prefResponseLang = document.getElementById("prefResponseLang");
const prefReadingDepth = document.getElementById("prefReadingDepth");
const prefStartupView = document.getElementById("prefStartupView");
const prefUserInitial = document.getElementById("prefUserInitial");
const prefFastInline = document.getElementById("prefFastInline");
const prefAutoThinkRouting = document.getElementById("prefAutoThinkRouting");
const prefAutoIndexPaper = document.getElementById("prefAutoIndexPaper");

function switchSettingsSectionTab(secName) {
  document.querySelectorAll("[data-sec-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.secTab === secName);
  });
  document.getElementById("settingsSecAi")?.classList.toggle("hidden", secName !== "ai");
  document.getElementById("settingsSecReading")?.classList.toggle("hidden", secName !== "reading");
  document.getElementById("settingsSecShortcuts")?.classList.toggle("hidden", secName !== "shortcuts");
}

document.querySelectorAll("[data-sec-tab]").forEach((btn) => {
  btn.addEventListener("click", () => switchSettingsSectionTab(btn.dataset.secTab));
});

function formatLocalResetTime(isoStr) {
  if (!isoStr) return "";
  const dt = new Date(isoStr);
  if (isNaN(dt.getTime())) return "";
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  const hh = String(dt.getHours()).padStart(2, "0");
  const mi = String(dt.getMinutes()).padStart(2, "0");
  return `${mm}/${dd} ${hh}:${mi} 초기화`;
}

function translateUsageLabel(group, windowText) {
  const g = /gemini/i.test(group) ? "Gemini" : /claude|gpt/i.test(group) ? "Claude/GPT" : group;
  const w = /weekly/i.test(windowText)
    ? "주간 잔여"
    : /five hour|5/i.test(windowText)
    ? "5시간 잔여"
    : windowText;
  return `${g} · ${w}`;
}

function renderAgyStatusBox(agy) {
  if (!agy) return;
  const btnLogin = document.getElementById("btnAgyBrowserLogin");
  const btnManual = document.getElementById("btnAgyManualCodeStart");
  const btnLogout = document.getElementById("btnAgyLogout");

  agyStatusBadge.classList.remove("ok", "warn");
  if (agy.logged_in) {
    agyStatusBadge.classList.add("ok");
    agyStatusBadge.textContent = "Antigravity 로그인됨";
    agyStatusDesc.textContent = `연결 경로: ${agy.agy_path}`;
    if (btnLogin) {
      btnLogin.className = "secondary-btn";
      btnLogin.textContent = "계정 전환 / 재로그인";
    }
    btnManual?.classList.remove("hidden");
    btnLogout?.classList.remove("hidden");
  } else if (agy.installed) {
    agyStatusBadge.classList.add("warn");
    agyStatusBadge.textContent = "로그인 필요";
    agyStatusDesc.textContent = `연결 경로: ${agy.agy_path} · Google 계정으로 로그인해 주세요.`;
    if (btnLogin) {
      btnLogin.className = "primary-olive-btn";
      btnLogin.textContent = "브라우저로 Antigravity 로그인";
    }
    btnManual?.classList.remove("hidden");
    btnLogout?.classList.add("hidden");
  } else {
    agyStatusBadge.classList.add("warn");
    agyStatusBadge.textContent = "Antigravity CLI 미설치";
    agyStatusDesc.textContent =
      agy.message || "이 PC에 agy가 없습니다. 오른쪽 탭에서 Gemini API 인증키를 입력해 바로 사용할 수 있습니다.";
    if (btnLogin) {
      btnLogin.className = "secondary-btn";
      btnLogin.textContent = "브라우저로 Antigravity 로그인";
    }
    btnLogout?.classList.add("hidden");
  }

  const items = agy.usage_items || [];
  if (items.length > 0) {
    agyUsageBox.innerHTML = items
      .map((it) => {
        const pct =
          it.remaining_pct !== null && it.remaining_pct !== undefined
            ? it.remaining_pct
            : 100;
        const resetLbl = formatLocalResetTime(it.reset_iso);
        return `
          <div class="usage-row">
            <span class="usage-label">${translateUsageLabel(it.group, it.window)}</span>
            <div class="usage-bar-track"><div class="usage-bar-fill" style="width:${Math.max(
              0,
              Math.min(100, pct)
            )}%"></div></div>
            <span class="usage-pct">${it.remaining_text}</span>
            <span class="usage-reset">${resetLbl}</span>
          </div>
        `;
      })
      .join("");
    agyUsageBox.classList.remove("hidden");
  } else if (agy.usage_lines && agy.usage_lines.length) {
    agyUsageBox.textContent = agy.usage_lines.join("\n");
    agyUsageBox.classList.remove("hidden");
  } else {
    agyUsageBox.classList.add("hidden");
  }
}

function switchSettingsProviderTab(prov) {
  state.modalProviderTab = prov;
  document.querySelectorAll("[data-provider-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.providerTab === prov);
  });
  panelProviderAgy?.classList.toggle("hidden", prov !== "agy");
  panelProviderApi?.classList.toggle("hidden", prov !== "gemini_api");

  const saved = state.engineStatus?.settings || {};
  const initM =
    prov === "gemini_api"
      ? saved.api_model || "gemini-2.5-flash"
      : saved.model_family || "gemini-4-neon";
  const initT =
    prov === "gemini_api"
      ? saved.api_think_level || "low"
      : saved.think_level || "low";

  populateModelAndThinkDropdowns(
    settingsModelSelect,
    settingsThinkSelect,
    prov,
    initM,
    initT
  );
}

async function openSettingsModal(initialSection = "ai") {
  settingsModal?.classList.remove("hidden");
  switchSettingsSectionTab(initialSection);
  agyManualCodeBox?.classList.add("hidden");
  geminiApiKeyInput.value = "";

  // Populate immediately (0ms) from cached engineStatus so dropdowns & state never flash empty
  if (state.engineStatus) {
    const st = state.engineStatus;
    const sv = st.settings || {};
    renderAgyStatusBox(st.agy);
    agyCustomPathInput.value = sv.agy_path || "";
    if (prefCitationStyle) prefCitationStyle.value = sv.citation_style || "APA";
    if (prefResponseLang) prefResponseLang.value = sv.response_lang || "ko_en";
    if (prefReadingDepth) prefReadingDepth.value = sv.reading_depth || "liner_standard";
    if (prefStartupView) prefStartupView.value = sv.startup_view || "home";
    if (prefUserInitial) prefUserInitial.value = sv.user_initial || "배";
    if (prefFastInline) prefFastInline.checked = sv.fast_inline !== false;
    if (prefAutoThinkRouting) prefAutoThinkRouting.checked = sv.auto_think_routing !== false;
    if (prefAutoIndexPaper) prefAutoIndexPaper.checked = sv.auto_index_paper !== false;
    geminiKeySavedHint.textContent = st.gemini_api_configured
      ? `현재 저장된 인증키: ${st.gemini_api_key_masked} (새 키를 입력하면 덮어씁니다)`
      : "저장된 Gemini API 키가 없습니다.";
    switchSettingsProviderTab(state.provider);
  }

  // Then asynchronously refresh live Antigravity quota/usage in the background
  try {
    const [statusResp, usageResp] = await Promise.all([
      fetch("/api/status"),
      fetch("/api/auth/agy/status"),
    ]);
    if (statusResp.ok) {
      const st = await statusResp.json();
      if (usageResp.ok) {
        st.agy = await usageResp.json();
      }
      applyEngineStatus(st);
      renderAgyStatusBox(st.agy);
    }
  } catch {}
}

document.getElementById("btnOpenSettings")?.addEventListener("click", () => openSettingsModal("ai"));
document.getElementById("btnCloseSettingsModal")?.addEventListener("click", () => {
  settingsModal?.classList.add("hidden");
});
document.getElementById("btnCancelSettings")?.addEventListener("click", () => {
  settingsModal?.classList.add("hidden");
});

document.querySelectorAll("[data-provider-tab]").forEach((btn) => {
  btn.addEventListener("click", () => switchSettingsProviderTab(btn.dataset.providerTab));
});

settingsModelSelect?.addEventListener("change", () => {
  populateModelAndThinkDropdowns(
    settingsModelSelect,
    settingsThinkSelect,
    state.modalProviderTab,
    settingsModelSelect.value,
    settingsThinkSelect.value
  );
});

document.getElementById("btnRefreshAgyStatus")?.addEventListener("click", async () => {
  agyStatusBadge.textContent = "확인 중...";
  const resp = await fetch("/api/auth/agy/status");
  if (resp.ok) {
    const agy = await resp.json();
    if (state.engineStatus) state.engineStatus.agy = agy;
    renderAgyStatusBox(agy);
    updateAuthIndicator();
    showToast(agy.logged_in ? "Antigravity 로그인 상태가 확인되었습니다." : agy.message);
  }
});

document.getElementById("btnAgyBrowserLogin")?.addEventListener("click", async () => {
  showToast("브라우저로 Antigravity 로그인을 시작합니다...");
  const resp = await fetch("/api/auth/agy/login-browser", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agy_path: agyCustomPathInput.value.trim() }),
  });
  const data = await resp.json().catch(() => ({}));
  showToast(data.message || "브라우저 로그인 창을 확인해 주세요.");
  if (data.auth_url) {
    agyAuthUrlDisplay.value = data.auth_url;
    agyManualCodeBox?.classList.remove("hidden");
  }
  if (!data.pending) {
    document.getElementById("btnRefreshAgyStatus")?.click();
  }
});

document.getElementById("btnAgyManualCodeStart")?.addEventListener("click", async () => {
  showToast("Antigravity 로그인 링크를 발급하는 중...");
  const resp = await fetch("/api/auth/agy/login-code-start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agy_path: agyCustomPathInput.value.trim() }),
  });
  const data = await resp.json().catch(() => ({}));
  if (data.auth_url) {
    agyAuthUrlDisplay.value = data.auth_url;
    agyAuthCodeInput.value = "";
    agyManualCodeBox?.classList.remove("hidden");
    showToast("링크를 열어 로그인한 뒤 인증 코드를 입력해 주세요.");
  } else {
    showToast(data.message || "로그인 링크를 가져오지 못했습니다.");
  }
});

document.getElementById("btnOpenAgyAuthUrl")?.addEventListener("click", () => {
  const url = agyAuthUrlDisplay.value.trim();
  if (!url) return;
  if (window.scholinarDesktop?.openExternalUrl) {
    window.scholinarDesktop.openExternalUrl(url);
  } else {
    window.open(url, "_blank");
  }
});

document.getElementById("btnSubmitAgyCode")?.addEventListener("click", async () => {
  const code = agyAuthCodeInput.value.trim();
  if (!code) {
    showToast("인증 코드를 입력해 주세요.");
    return;
  }
  const resp = await fetch("/api/auth/agy/login-code-submit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  const data = await resp.json().catch(() => ({}));
  showToast(data.message || "인증 코드를 제출했습니다.");
  if (data.ok) {
    agyManualCodeBox?.classList.add("hidden");
    document.getElementById("btnRefreshAgyStatus")?.click();
  }
});

document.getElementById("btnAgyLogout")?.addEventListener("click", async () => {
  const resp = await fetch("/api/auth/agy/logout", { method: "POST" });
  const data = await resp.json().catch(() => ({}));
  showToast(data.message || "로그아웃 완료");
  document.getElementById("btnRefreshAgyStatus")?.click();
});

document.getElementById("btnToggleApiKeyVis")?.addEventListener("click", (e) => {
  const isPw = geminiApiKeyInput.type === "password";
  geminiApiKeyInput.type = isPw ? "text" : "password";
  e.currentTarget.textContent = isPw ? "숨김" : "표시";
});

document.getElementById("btnTestApiKey")?.addEventListener("click", async () => {
  showToast("Gemini API 인증키 연결을 테스트하고 있습니다...");
  const resp = await fetch("/api/auth/gemini/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_key: geminiApiKeyInput.value.trim() }),
  });
  const data = await resp.json().catch(() => ({}));
  showToast(data.ok ? data.message : `오류: ${data.message}`);
});

document.getElementById("btnSaveSettings")?.addEventListener("click", async () => {
  const prov = state.modalProviderTab;
  const payload = {
    provider: prov,
    agy_path: agyCustomPathInput.value.trim(),
    citation_style: prefCitationStyle?.value || "APA",
    response_lang: prefResponseLang?.value || "ko_en",
    reading_depth: prefReadingDepth?.value || "liner_standard",
    startup_view: prefStartupView?.value || "home",
    user_initial: (prefUserInitial?.value || "배").trim() || "배",
    fast_inline: prefFastInline ? prefFastInline.checked : true,
    auto_think_routing: prefAutoThinkRouting ? prefAutoThinkRouting.checked : true,
    auto_index_paper: prefAutoIndexPaper ? prefAutoIndexPaper.checked : true,
  };
  if (geminiApiKeyInput.value.trim()) {
    payload.gemini_api_key = geminiApiKeyInput.value.trim();
  }
  if (prov === "gemini_api") {
    payload.api_model = settingsModelSelect.value;
    payload.api_think_level = settingsThinkSelect.value;
  } else {
    payload.model_family = settingsModelSelect.value;
    payload.think_level = settingsThinkSelect.value;
  }

  const resp = await fetch("/api/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (resp.ok) {
    const st = await resp.json();
    applyEngineStatus(st);
    settingsModal?.classList.add("hidden");
    showToast("환경설정이 저장되었습니다.");
  } else {
    showToast("설정 저장에 실패했습니다.");
  }
});

// Global Ctrl+, shortcut, modal backdrop clicks, input Enter keys & Escape hierarchy
document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) {
      if (backdrop === deleteThreadModal) {
        closeDeleteThreadModal();
      } else {
        backdrop.classList.add("hidden");
      }
    }
  });
});

document.getElementById("arxivUrlInput")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    document.getElementById("btnConfirmImportUrl")?.click();
  }
});

document.getElementById("commentNoteInput")?.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    document.getElementById("btnSaveComment")?.click();
  }
});

document.getElementById("agyAuthCodeInput")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    document.getElementById("btnSubmitAgyCode")?.click();
  }
});

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === ",") {
    e.preventDefault();
    openSettingsModal("ai");
    return;
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n") {
    e.preventDefault();
    enterHomeDraftView();
    return;
  }

  if (
    e.key === "Enter" &&
    deleteThreadModal &&
    !deleteThreadModal.classList.contains("hidden")
  ) {
    const activeEl = document.activeElement;
    if (
      activeEl === document.getElementById("btnCancelDeleteThread") ||
      activeEl === document.getElementById("btnCloseDeleteThreadModal")
    ) {
      return;
    }
    e.preventDefault();
    confirmPendingThreadDelete();
    return;
  }

  if (e.key === "Escape") {
    const openModal = document.querySelector(".modal-backdrop:not(.hidden)");
    if (openModal) {
      if (openModal === deleteThreadModal) {
        closeDeleteThreadModal();
      } else {
        openModal.classList.add("hidden");
      }
      return;
    }
    if (threadActionPopover && !threadActionPopover.classList.contains("hidden")) {
      closeThreadActionPopover();
      return;
    }
    if (!railMorePopover?.classList.contains("hidden")) {
      railMorePopover?.classList.add("hidden");
      return;
    }
    if (!skillsDropdown?.classList.contains("hidden")) {
      skillsDropdown?.classList.add("hidden");
      return;
    }
    if (threadSideCards?.classList.contains("floating-open")) {
      threadSideCards.classList.remove("floating-open");
      return;
    }
    if (!termDrawer?.classList.contains("hidden")) {
      if (state.termAbortController) state.termAbortController.abort();
      termDrawer?.classList.add("hidden");
    }
  }
});

// Desktop Native Menu Shortcuts & File-Manager "Open With Scholinar"
if (window.scholinarDesktop) {
  window.scholinarDesktop.onMenuAction?.(async ({ action }) => {
    if (action === "open-pdf") {
      await triggerNativeOrWebPdfOpen();
    } else if (action === "import-url") {
      await openLibraryModal(true);
    } else if (action === "open-library") {
      await openLibraryModal(false);
    } else if (action === "open-settings") {
      await openSettingsModal("ai");
    } else if (action === "new-thread") {
      document.getElementById("btnNewThread")?.click();
    } else if (action === "quick-summary") {
      await sendChatMessage({ message: "매우 빠르게 읽는 것을 도와줘", skill: "quick_summary" });
    } else if (action === "paragraph-start") {
      await sendChatMessage({ message: "한 문단씩 읽혀줘.", skill: "paragraph_start" });
    } else if (action === "paragraph-next") {
      await sendChatMessage({ message: "다음", skill: "paragraph_next" });
    }
  });

  window.scholinarDesktop.onExternalPaperIngested?.(async (paper) => {
    if (!paper) return;
    if (!state.libraryPapers.some((x) => x.id === paper.id)) {
      state.libraryPapers.unshift(paper);
    }
    await attachPaperToCurrentThread(paper);
    showToast(`파일 탐색기에서 '${paper.title.slice(0, 30)}' 논문을 열었습니다.`);
  });

  window.scholinarDesktop.onPaperBriefUpdated?.((payload) => {
    if (!payload?.paper_id) return;
    const { paper_id, status } = payload;
    const libTarget = state.libraryPapers.find((p) => p.id === paper_id);
    if (libTarget) {
      libTarget.paper_brief_status = status;
      if (status === "ready" || status === "fallback") {
        libTarget.has_paper_brief = true;
      }
    }
    if (state.currentThread?.papers) {
      const thTarget = state.currentThread.papers.find((p) => p.id === paper_id);
      if (thTarget) {
        thTarget.paper_brief_status = status;
        if (status === "ready" || status === "fallback") {
          thTarget.has_paper_brief = true;
        }
      }
      renderSideCards(state.currentThread);
    }
  });

  window.scholinarDesktop.onThreadUpdated?.(async (payload) => {
    if (!payload?.thread_id) return;
    const { thread_id, title, title_source, title_locked, pinned, stream_finished } = payload;
    if (stream_finished) {
      state.serverStreamingThreadIds.delete(thread_id);
      syncComposerStreamButtons();
      // If viewing a window-reloaded thread whose backend job just completed, reload its finalized messages
      if (
        state.activeView === "thread" &&
        state.currentThread?.id === thread_id &&
        !state.activeStreams.has(thread_id)
      ) {
        await loadThread(thread_id);
      }
    }
    if (state.currentThread?.id === thread_id) {
      if (title && (!state.currentThread.title_locked || title_source === "user" || title_locked)) {
        state.currentThread.title = title;
      }
      if (title_source) state.currentThread.title_source = title_source;
      if (typeof title_locked === "boolean") state.currentThread.title_locked = title_locked;
      if (typeof pinned === "boolean") state.currentThread.pinned = pinned;
      syncHeaderThreadDisplay(state.currentThread);
    }
    await refreshThreadsListFromServer();
    renderThreadHistoryList();
    if (state.activeView === "threads_hub") renderThreadsHub();
    if (state.activeView === "home") renderHomeViewExtras();
  });
}

bootstrap();
