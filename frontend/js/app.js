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
  threads: [],
  currentThread: null,
  libraryPapers: [],
  quotedSelection: "",
  quotedPage: null,
  pendingCommentSelection: null,
  selectedHighlightColor: "#fff176",
  chatAbortController: null,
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
const pdfPane = document.getElementById("pdfPane");
const splitResizer = document.getElementById("splitResizer");
const messagesContainer = document.getElementById("messagesContainer");
const chatScrollArea = document.getElementById("chatScrollArea");
const chatInput = document.getElementById("chatInput");
const composerContextBar = document.getElementById("composerContextBar");
const threadTitleEl = document.getElementById("threadTitleEl");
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
    btnOpenLibrary?.classList.remove("has-active-paper");
    if (chatInput) {
      chatInput.placeholder = "작성할 논문의 주제를 설명해 주세요";
    }
  },
});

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
    }

    if (state.threads.length > 0) {
      await loadThread(state.threads[0].id);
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
  setTimeout(() => {
    if (pdfReader.zoomSelect.value === "page-width" && pdfReader.currentPdfDoc) {
      pdfReader.pdfViewer.currentScaleValue = "page-width";
    }
  }, 260);
}

document.getElementById("btnBrandToggle")?.addEventListener("click", () => toggleSidebar());
document.getElementById("btnCollapseSidebar")?.addEventListener("click", () => toggleSidebar(false));
document.getElementById("btnHeaderHistory")?.addEventListener("click", () => toggleSidebar());

document.getElementById("navSkillsBtn")?.addEventListener("click", (e) => {
  e.stopPropagation();
  document.getElementById("skillsDropdown")?.classList.remove("hidden");
  chatInput?.focus();
});

document.getElementById("btnOpenSettingsRail")?.addEventListener("click", (e) => {
  e.stopPropagation();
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

// ---------- Thread Management ----------
async function loadThread(threadId) {
  const resp = await fetch(`/api/threads/${threadId}`);
  if (!resp.ok) return;
  const th = await resp.json();
  state.currentThread = th;
  threadTitleEl.textContent = th.title || "논문 속독";
  termDrawer.classList.add("hidden");

  const activePaperForCount =
    state.libraryPapers.find((p) => p.id === th.active_paper_id) ||
    (th.papers || []).find((p) => p.id === th.active_paper_id);
  const paraTotal =
    activePaperForCount?.paragraphs?.length ||
    activePaperForCount?.paragraph_count ||
    0;
  updateParagraphNavPills(th.current_paragraph_idx ?? -1, paraTotal);

  if (th.active_paper_id) {
    btnOpenLibrary?.classList.add("has-active-paper");
    if (chatInput) {
      chatInput.placeholder = "논문에 대해 질문하거나 작성할 주제를 설명해 주세요";
    }
  } else {
    btnOpenLibrary?.classList.remove("has-active-paper");
    if (chatInput) {
      chatInput.placeholder = "작성할 논문의 주제를 설명해 주세요";
    }
  }

  renderMessages(th);
  renderSideCards(th);
  renderThreadHistoryList();
}

function renderMessages(thread) {
  messagesContainer.innerHTML = "";
  const msgs = thread.messages || [];

  if (msgs.length === 0) {
    const welcome = document.createElement("div");
    welcome.className = "msg-assistant-wrap msg-enter";
    const samplePaper = state.libraryPapers[0];
    welcome.innerHTML = `
      <div class="reasoning-badge"><span class="reasoning-text">추론 완료</span></div>
      <div class="msg-prose">
        <p>빠르게 읽고 싶은 논문의 PDF를 올리거나 제목, arXiv 번호 또는 링크를 보내주세요. 연구 질문, 방법, 핵심 결과와 한계를 짧게 정리해 드릴게요.</p>
      </div>
      <div class="followup-section">
        <div class="followup-heading">논문 독해를 시작해 볼까요?</div>
        <div class="followup-cards">
          <button type="button" class="followup-card-btn" id="btnWelcomeUpload">
            내 컴퓨터에서 <span class="fup-olive-term">논문 PDF 파일</span> 열기 (Ctrl+O)
          </button>
          ${
            samplePaper
              ? `<button type="button" class="followup-card-btn" id="btnWelcomeSample">
                  도서관의 <span class="fup-olive-term">${escapeHtml(samplePaper.title.slice(0, 54))}</span> 논문으로 1분 핵심 읽기 시작
                </button>`
              : ""
          }
          <button type="button" class="followup-card-btn" id="btnWelcomeArxiv">
            <span class="fup-olive-term">arXiv 번호 · DOI · PDF 링크</span>로 원문 불러오기
          </button>
        </div>
      </div>
    `;
    messagesContainer.appendChild(welcome);

    welcome.querySelector("#btnWelcomeUpload")?.addEventListener("click", () => {
      triggerNativeOrWebPdfOpen();
    });
    welcome.querySelector("#btnWelcomeSample")?.addEventListener("click", async () => {
      if (!samplePaper) return;
      await attachPaperToCurrentThread(samplePaper);
      await sendChatMessage({
        message: "매우 빠르게 읽는 것을 도와줘",
        skill: "quick_summary",
        paperId: samplePaper.id,
      });
    });
    welcome.querySelector("#btnWelcomeArxiv")?.addEventListener("click", () => {
      openLibraryModal(true);
    });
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

// ---------- Send Chat & Stream SSE ----------
async function sendChatMessage({
  message,
  skill = "auto",
  paperId = null,
} = {}) {
  const text = (message !== undefined ? message : chatInput.value).trim();
  if (!text || !state.currentThread) return;

  if (state.chatAbortController) {
    state.chatAbortController.abort();
  }
  state.chatAbortController = new AbortController();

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
    messagesContainer.innerHTML = "";
  }

  const activePid =
    paperId ||
    pdfReader.activePaperId ||
    state.currentThread.active_paper_id ||
    null;
  const activePaperObj = state.libraryPapers.find((p) => p.id === activePid) || null;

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

  btnSendChat.classList.add("hidden");
  btnStopStream.classList.remove("hidden");

  try {
    const resp = await fetch(`/api/threads/${state.currentThread.id}/chat/stream`, {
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
      signal: state.chatAbortController.signal,
    });

    if (!resp.ok || !resp.body) {
      throw new Error(`HTTP ${resp.status}`);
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

        if (evt.type === "paper_read") {
          assistantShell.setReadPaper(evt.paper);
          if (
            evt.paper?.id &&
            !pdfPane.classList.contains("hidden") &&
            pdfReader.activePaperId !== evt.paper.id
          ) {
            await openPaperInRightPane(evt.paper.id);
          }
        } else if (evt.type === "focus_paragraph") {
          const pIdx = Number(evt.paragraph?.index ?? state.currentThread?.current_paragraph_idx ?? 0);
          const pTotal = Number(evt.total || 0);
          updateParagraphNavPills(pIdx, pTotal);
          await openPaperInRightPane(evt.paper_id, evt.paragraph);
        } else if (evt.type === "reasoning_start") {
          assistantShell.setReasoningMeta(evt);
        } else if (evt.type === "thinking_delta") {
          assistantShell.appendThinking(evt.text);
        } else if (evt.type === "reasoning_done") {
          assistantShell.markReasoningDone(evt.elapsed);
        } else if (evt.type === "delta") {
          assistantShell.appendDelta(evt.text);
          scrollChatToBottom(false);
        } else if (evt.type === "error") {
          assistantShell.setMarkdown(`**오류:** ${evt.message}`);
        } else if (evt.type === "done" && evt.message) {
          assistantShell.finalize(evt.message);
          state.currentThread.messages = state.currentThread.messages || [];
          state.currentThread.messages.push(evt.message);
          scrollChatToBottom(false);
        }
      }
    }

    const thResp = await fetch(`/api/threads/${state.currentThread.id}`);
    if (thResp.ok) {
      const fresh = await thResp.json();
      state.currentThread = fresh;
      threadTitleEl.textContent = fresh.title;
      renderSideCards(fresh);
      renderThreadHistoryList();
    }
  } catch (err) {
    if (err.name === "AbortError") {
      assistantShell.markReasoningDone(0);
      showToast("생성을 중지했습니다.");
    } else {
      assistantShell.setMarkdown(`**응답 오류:** ${err.message}`);
    }
  } finally {
    btnStopStream.classList.add("hidden");
    btnSendChat.classList.remove("hidden");
    state.chatAbortController = null;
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
async function handlePdfFilesUpload(fileList) {
  const files = Array.from(fileList || []).filter(
    (f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf")
  );
  if (!files.length) {
    showToast("PDF 파일을 선택해 주세요.");
    return;
  }

  showToast(`논문 분석 중: ${files[0].name}...`);
  let lastUploaded = null;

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
    lastUploaded = await resp.json();
    if (!state.libraryPapers.some((x) => x.id === lastUploaded.id)) {
      state.libraryPapers.unshift(lastUploaded);
    }
  }

  if (lastUploaded && state.currentThread) {
    const thResp = await fetch(`/api/threads/${state.currentThread.id}`);
    if (thResp.ok) {
      state.currentThread = await thResp.json();
      threadTitleEl.textContent = state.currentThread.title;
      renderSideCards(state.currentThread);
    }
    btnOpenLibrary?.classList.add("has-active-paper");
    chatInput?.setAttribute("placeholder", "논문에 대해 질문하거나 작성할 주제를 설명해 주세요");
    showToast(`'${lastUploaded.title.slice(0, 34)}' 논문이 채팅에 첨부되었습니다.`);
  }
}

async function attachPaperToCurrentThread(paper) {
  if (!state.currentThread || !paper) return;
  const resp = await fetch(`/api/threads/${state.currentThread.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      active_paper_id: paper.id,
      add_paper_id: paper.id,
      title:
        state.currentThread.title === "논문 속독"
          ? (paper.title || "논문 속독").slice(0, 42)
          : undefined,
    }),
  });
  if (resp.ok) {
    state.currentThread = await resp.json();
    threadTitleEl.textContent = state.currentThread.title;
    renderSideCards(state.currentThread);
    renderThreadHistoryList();
  }
  await openPaperInRightPane(paper.id);
}

// ---------- Artifacts: Save as Document & Mindmap ----------
async function saveAnswerAsDocument(markdownContent, paper) {
  if (!state.currentThread) return;
  const title = paper
    ? `${paper.title.slice(0, 28)} — 독해 노트`
    : "논문 독해 노트";
  const resp = await fetch(
    `/api/threads/${state.currentThread.id}/artifacts/document`,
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
    state.currentThread.artifacts = [art, ...(state.currentThread.artifacts || [])];
    renderSideCards(state.currentThread);
    showToast("답변을 새 문서(결과물)로 저장했습니다.");
    openArtifactViewerModal(art);
  }
}

async function createAnswerMindmap(markdownContent, paper) {
  if (!state.currentThread) return;
  showToast("답변을 바탕으로 마인드맵을 생성하고 있습니다...");
  const title = paper
    ? `${paper.title.slice(0, 26)} 마인드맵`
    : "논문 핵심 마인드맵";
  const resp = await fetch(
    `/api/threads/${state.currentThread.id}/artifacts/mindmap`,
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
    state.currentThread.artifacts = [art, ...(state.currentThread.artifacts || [])];
    renderSideCards(state.currentThread);
    openArtifactViewerModal(art);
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

// ---------- Thread History List in Expanded Sidebar ----------
function renderThreadHistoryList() {
  const container = document.getElementById("threadListContainer");
  if (!container) return;
  container.innerHTML = "";
  state.threads.forEach((th) => {
    const row = document.createElement("div");
    row.className = `thread-item ${
      state.currentThread?.id === th.id ? "active" : ""
    }`;
    row.innerHTML = `
      <span class="thread-item-title">${escapeHtml(th.title || "논문 속독")}</span>
      <button type="button" class="thread-del-btn" title="삭제">✕</button>
    `;
    row.addEventListener("click", async (e) => {
      if (e.target.closest(".thread-del-btn")) return;
      await loadThread(th.id);
    });
    row.querySelector(".thread-del-btn")?.addEventListener("click", async (e) => {
      e.stopPropagation();
      await fetch(`/api/threads/${th.id}`, { method: "DELETE" });
      const listResp = await fetch("/api/threads");
      state.threads = listResp.ok ? await listResp.json() : [];
      if (state.threads.length) {
        await loadThread(state.threads[0].id);
      } else {
        const createResp = await fetch("/api/threads", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "논문 속독" }),
        });
        if (createResp.ok) {
          const created = await createResp.json();
          state.threads = [created];
          await loadThread(created.id);
        }
      }
    });
    container.appendChild(row);
  });
}

// ---------- UI Event Bindings ----------
document.getElementById("btnNewThread")?.addEventListener("click", async () => {
  const resp = await fetch("/api/threads", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "논문 속독" }),
  });
  if (resp.ok) {
    const created = await resp.json();
    state.threads.unshift(created);
    await loadThread(created.id);
  }
});

threadTitleEl?.addEventListener("click", async () => {
  const currentThread = /** @type {any} */ (state.currentThread);
  if (!currentThread || threadTitleEl.querySelector("input")) return;
  const prevTitle = currentThread.title || "논문 속독";
  const threadId = currentThread.id;
  const input = document.createElement("input");
  input.type = "text";
  input.value = prevTitle;
  input.className = "thread-title-inline-input";
  input.style.cssText =
    "font:inherit;color:inherit;background:#fff;border:1px solid #5f711f;border-radius:6px;padding:2px 8px;min-width:180px;outline:none;";

  let committed = false;
  const finish = async (save) => {
    if (committed) return;
    committed = true;
    const next = input.value.trim();
    if (save && next && next !== prevTitle) {
      const resp = await fetch(`/api/threads/${threadId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: next }),
      });
      if (resp.ok) {
        const updatedThread = await resp.json();
        state.currentThread = updatedThread;
        threadTitleEl.textContent = updatedThread?.title || next;
        const listResp = await fetch("/api/threads");
        if (listResp.ok) state.threads = await listResp.json();
        renderThreadHistoryList();
        return;
      }
    }
    threadTitleEl.textContent = prevTitle;
  };

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      finish(false);
    }
  });
  input.addEventListener("blur", () => finish(true));

  threadTitleEl.textContent = "";
  threadTitleEl.appendChild(input);
  input.focus();
  input.select();
});

btnToggleArtifactsCompact?.addEventListener("click", () => {
  threadSideCards.classList.toggle("floating-open");
});

document.getElementById("btnQuickNewNote")?.addEventListener("click", () => {
  saveAnswerAsDocument(
    "### 독해 연구 노트\n논문을 읽으며 정리한 핵심 논점과 아이디어를 기록해 보세요.",
    state.libraryPapers.find((p) => p.id === pdfReader.activePaperId)
  );
});

async function triggerNativeOrWebPdfOpen() {
  if (window.scholinarDesktop?.pickAndIngestPdfs) {
    const papers = await window.scholinarDesktop.pickAndIngestPdfs(
      state.currentThread?.id || null
    );
    if (papers && papers.length > 0) {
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
          threadTitleEl.textContent = state.currentThread.title;
          renderSideCards(state.currentThread);
          renderThreadHistoryList();
        }
      }
      btnOpenLibrary?.classList.add("has-active-paper");
      chatInput?.setAttribute("placeholder", "논문에 대해 질문하거나 작성할 주제를 설명해 주세요");
      showToast(`'${last.title.slice(0, 32)}' 논문이 채팅에 첨부되었습니다.`);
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
  state.chatAbortController?.abort();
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
            threadTitleEl.textContent = state.currentThread.title;
            renderSideCards(state.currentThread);
            renderThreadHistoryList();
          }
        }
        btnOpenLibrary?.classList.add("has-active-paper");
        chatInput?.setAttribute("placeholder", "논문에 대해 질문하거나 작성할 주제를 설명해 주세요");
        showToast(`'${last.title.slice(0, 32)}' 논문이 채팅에 첨부되었습니다.`);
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
      backdrop.classList.add("hidden");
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

  if (e.key === "Escape") {
    const openModal = document.querySelector(".modal-backdrop:not(.hidden)");
    if (openModal) {
      openModal.classList.add("hidden");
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
}

bootstrap();
