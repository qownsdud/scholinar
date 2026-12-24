// @ts-nocheck
import * as pdfjsLib from "/vendor/pdfjs/build/pdf.mjs";
import {
  renderAcademicMarkdown,
  renderFollowupLabelHtml,
  stripMarkupForPlainPrompt,
} from "./chat_ui.js";

globalThis.pdfjsLib = pdfjsLib;
pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/build/pdf.worker.mjs";

const pdfjsViewer = await import("/vendor/pdfjs/web/pdf_viewer.mjs");

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const SVG_BULB_OUTLINE = `<svg viewBox="0 0 18 18" width="15.5" height="15.5" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
  <path d="M6.8 13h4.4M7.5 15.2h3M9 2.5a4.6 4.6 0 0 0-2.7 8.3c.5.4.8 1 .9 1.7h3.6c.1-.7.4-1.3.9-1.7A4.6 4.6 0 0 0 9 2.5Z"/>
</svg>`;

const SVG_TRANSLATE_OUTLINE = `<svg viewBox="0 0 18 18" width="15.5" height="15.5" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
  <path d="M2.5 4.5h6.5M5.7 2.8v1.7M7.6 4.5c-.4 2.3-1.8 4.2-4.2 5.4M4.2 6.4c.9 1.2 2.2 2.3 3.7 3.1"/>
  <path d="m10.2 15 2.5-6.5L15.2 15M11 13.1h3.4"/>
</svg>`;

export function cleanSelectedPdfText(raw) {
  if (!raw) return "";
  const ligMap = {
    "\ufb00": "ff",
    "\ufb01": "fi",
    "\ufb02": "fl",
    "\ufb03": "ffi",
    "\ufb04": "ffl",
    "\u00ad": "",
    "\u0000": "",
  };
  let s = String(raw);
  for (const [k, v] of Object.entries(ligMap)) {
    s = s.split(k).join(v);
  }
  s = s.replace(/([A-Za-z])-\s*\n\s*([a-z])/g, "$1$2");
  s = s.replace(/\s*\n\s*/g, " ");
  s = s.replace(/[ \t]{2,}/g, " ");
  return s.trim();
}

function extractNormalizedPageRects(range, pageDiv) {
  const pageRect = pageDiv.getBoundingClientRect();
  if (!pageRect.width || !pageRect.height) return [];

  const rawList = Array.from(range.getClientRects()).filter(
    (r) => r.width > 1 && r.height > 2
  );
  const inside = rawList.filter(
    (r) =>
      r.bottom > pageRect.top + 1 &&
      r.top < pageRect.bottom - 1 &&
      r.right > pageRect.left + 1 &&
      r.left < pageRect.right - 1
  );

  inside.sort((a, b) => (Math.abs(a.top - b.top) > 4 ? a.top - b.top : a.left - b.left));

  const merged = [];
  for (const r of inside) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(r.top - prev.top) < 4.5 &&
      Math.abs(r.height - prev.height) < 6 &&
      r.left <= prev.right + 10
    ) {
      prev.left = Math.min(prev.left, r.left);
      prev.top = Math.min(prev.top, r.top);
      prev.right = Math.max(prev.right, r.right);
      prev.bottom = Math.max(prev.bottom, r.bottom);
      prev.width = prev.right - prev.left;
      prev.height = prev.bottom - prev.top;
    } else {
      merged.push({
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      });
    }
  }

  return merged.map((m) => ({
    left: Number(((m.left - pageRect.left) / pageRect.width).toFixed(4)),
    top: Number(((m.top - pageRect.top) / pageRect.height).toFixed(4)),
    width: Number((m.width / pageRect.width).toFixed(4)),
    height: Number((m.height / pageRect.height).toFixed(4)),
  }));
}

export class ScholinarPdfReader {
  constructor({
    onAddQuoteToChat,
    onAskInChat,
    onTriggerPaperSummary,
    onSpeakText,
    onOpenCommentModal,
    onToast,
    getModelConfig,
    onAllTabsClosed,
  }) {
    this.onAddQuoteToChat = onAddQuoteToChat;
    this.onAskInChat = onAskInChat;
    this.onTriggerPaperSummary = onTriggerPaperSummary;
    this.onSpeakText = onSpeakText;
    this.onOpenCommentModal = onOpenCommentModal;
    this.onToast = onToast;
    this.getModelConfig = getModelConfig;
    this.onAllTabsClosed = onAllTabsClosed;

    this.viewerContainer = document.getElementById("viewerContainer");
    this.viewerEl = document.getElementById("viewer");
    this.selectionMenu = document.getElementById("pdfSelectionMenu");
    this.inlineCard = document.getElementById("pdfInlineAiCard");
    this.inlineCardHeader = document.getElementById("pdfInlineCardHeader");
    this.inlineModeIcon = document.getElementById("inlineCardModeIcon");
    this.inlineLoading = document.getElementById("inlineCardLoading");
    this.inlineTextEl = document.getElementById("inlineCardText");
    this.inlineFollowupsWrap = document.getElementById("inlineCardFollowups");
    this.inlineFollowupsList = document.getElementById("inlineFollowupsList");
    this.btnDismissFloat = document.getElementById("btnDismissPdfFloat");

    this.pageNumberInput = document.getElementById("pageNumberInput");
    this.pageCountEl = document.getElementById("pageCountEl");
    this.zoomSelect = document.getElementById("zoomSelect");
    this.findWrap = document.getElementById("pdfFindWrap");
    this.findInput = document.getElementById("pdfFindInput");
    this.findCountEl = document.getElementById("pdfFindCount");
    this.tabsListEl = document.getElementById("pdfTabsList");
    this.annotationsListEl = document.getElementById("annotationsListEl");

    /** @type {any[]} */
    this.openTabs = [];
    /** @type {string | null} */
    this.activePaperId = null;
    /** @type {any} */
    this.currentPdfDoc = null;
    /** @type {any} */
    this.loadingTask = null;

    /** @type {any[]} */
    this.annotations = [];
    /** @type {any} */
    this.activeSelectionState = null;
    /** @type {any} */
    this.pinnedInlineSelection = null;
    /** @type {any} */
    this.guidedParagraphFocus = null;
    /** @type {AbortController | null} */
    this.inlineAbortController = null;
    this.lastInlineAnswerPlain = "";
    /** @type {number | null} */
    this.inlineTypeTimer = null;
    /** @type {string | null} */
    this.pulsingAnnotationId = null;
    this.pageTextSnippetCache = new Map(); // `${paperId}:${pageNum}` -> snippet

    this._initPdfJsViewer();
    this._bindToolbarEvents();
    this._bindSelectionEvents();
    this._bindInlineCardEvents();
  }

  _initPdfJsViewer() {
    this.eventBus = new pdfjsViewer.EventBus();
    this.linkService = new pdfjsViewer.PDFLinkService({
      eventBus: this.eventBus,
    });
    this.findController = new pdfjsViewer.PDFFindController({
      eventBus: this.eventBus,
      linkService: this.linkService,
    });

    this.pdfViewer = new pdfjsViewer.PDFViewer({
      container: this.viewerContainer,
      viewer: this.viewerEl,
      eventBus: this.eventBus,
      linkService: this.linkService,
      findController: this.findController,
      textLayerMode: 1,
      annotationMode: 2,
      removePageBorders: true,
    });
    this.linkService.setViewer(this.pdfViewer);

    this.eventBus.on("pagesinit", () => {
      this.pdfViewer.currentScaleValue = "page-width";
      if (this.zoomSelect) {
        this.zoomSelect.value = "page-width";
      }
      this.pageCountEl.textContent = String(this.pdfViewer.pagesCount || 1);
      this.pageNumberInput.max = String(this.pdfViewer.pagesCount || 1);
      this.pageNumberInput.value = String(this.pdfViewer.currentPageNumber || 1);
    });

    this.eventBus.on("pagechanging", (evt) => {
      this.pageNumberInput.value = String(evt.pageNumber || 1);
    });

    this.eventBus.on("pagerendered", (evt) => {
      const pageNum = evt.pageNumber;
      const pageDiv = evt.source?.div;
      if (pageDiv) {
        this._renderOverlaysForPage(pageNum, pageDiv);
      }
    });

    const updateFindCountLabel = (matchesCount) => {
      if (!this.findCountEl) return;
      const q = this.findInput?.value.trim() || "";
      if (!q) {
        this.findCountEl.textContent = "";
        return;
      }
      const total = Number(matchesCount?.total || 0);
      const current = Number(matchesCount?.current || 0);
      this.findCountEl.textContent = total > 0 ? `${current}/${total}` : "0/0";
    };

    this.eventBus.on("updatefindmatchescount", (evt) => {
      updateFindCountLabel(evt.matchesCount);
    });

    this.eventBus.on("updatefindcontrolstate", (evt) => {
      if (evt.matchesCount) {
        updateFindCountLabel(evt.matchesCount);
      }
    });
  }

  async getPageSnippet(pageNumber = 1) {
    if (!this.currentPdfDoc || !this.activePaperId) return "";
    const key = `${this.activePaperId}:${pageNumber}`;
    if (this.pageTextSnippetCache.has(key)) {
      return this.pageTextSnippetCache.get(key);
    }
    try {
      const pno = Math.max(1, Math.min(this.currentPdfDoc.numPages, Number(pageNumber) || 1));
      const page = await this.currentPdfDoc.getPage(pno);
      const tc = await page.getTextContent();
      const snippet = cleanSelectedPdfText(tc.items.slice(0, 45).map((i) => i.str || "").join(" ")).slice(0, 170);
      this.pageTextSnippetCache.set(key, snippet);
      return snippet;
    } catch {
      return "";
    }
  }

  _bindToolbarEvents() {
    document.getElementById("btnPrevPage")?.addEventListener("click", () => {
      if (this.pdfViewer.currentPageNumber > 1) {
        this.pdfViewer.currentPageNumber -= 1;
      }
    });

    document.getElementById("btnNextPage")?.addEventListener("click", () => {
      if (this.pdfViewer.currentPageNumber < this.pdfViewer.pagesCount) {
        this.pdfViewer.currentPageNumber += 1;
      }
    });

    this.pageNumberInput?.addEventListener("change", () => {
      const val = parseInt(this.pageNumberInput.value, 10);
      if (!isNaN(val) && val >= 1 && val <= this.pdfViewer.pagesCount) {
        this.pdfViewer.currentPageNumber = val;
      } else {
        this.pageNumberInput.value = String(this.pdfViewer.currentPageNumber || 1);
      }
    });

    this.zoomSelect?.addEventListener("change", () => {
      const v = this.zoomSelect.value;
      if (v === "page-width") {
        this.pdfViewer.currentScaleValue = "page-width";
      } else {
        this.pdfViewer.currentScale = parseFloat(v);
      }
    });

    document.getElementById("btnZoomIn")?.addEventListener("click", () => {
      const next = Math.min(3.0, Number((this.pdfViewer.currentScale + 0.15).toFixed(2)));
      this.pdfViewer.currentScale = next;
      this._syncZoomLabel(next);
    });

    document.getElementById("btnZoomOut")?.addEventListener("click", () => {
      const next = Math.max(0.5, Number((this.pdfViewer.currentScale - 0.15).toFixed(2)));
      this.pdfViewer.currentScale = next;
      this._syncZoomLabel(next);
    });

    // Ctrl/Cmd + Mouse Wheel zoom inside PDF viewport
    this.viewerContainer?.addEventListener(
      "wheel",
      (e) => {
        if (!(e.ctrlKey || e.metaKey) || !this.currentPdfDoc) return;
        e.preventDefault();
        const step = e.deltaY < 0 ? 0.1 : -0.1;
        const next = Math.max(
          0.5,
          Math.min(3.0, Number((this.pdfViewer.currentScale + step).toFixed(2)))
        );
        this.pdfViewer.currentScale = next;
        this._syncZoomLabel(next);
      },
      { passive: false }
    );

    const toggleSearch = (forceOpen = null) => {
      const shouldOpen =
        forceOpen !== null ? forceOpen : this.findWrap?.classList.contains("hidden");
      this.findWrap?.classList.toggle("hidden", !shouldOpen);
      if (shouldOpen) {
        this.findInput?.focus();
        this.findInput?.select();
      } else if (this.findInput) {
        this.findInput.value = "";
        if (this.findCountEl) this.findCountEl.textContent = "";
        this.eventBus.dispatch("find", {
          source: window,
          type: "",
          query: "",
          phraseSearch: true,
          caseSensitive: false,
          highlightAll: false,
          findPrevious: false,
        });
      }
    };

    const runFindStep = (findPrevious = false) => {
      const query = this.findInput?.value.trim() || "";
      if (!query) return;
      this.eventBus.dispatch("find", {
        source: window,
        type: "again",
        query,
        phraseSearch: true,
        caseSensitive: false,
        highlightAll: true,
        findPrevious,
      });
    };

    document.getElementById("btnTogglePdfSearch")?.addEventListener("click", () => toggleSearch());
    document.getElementById("btnClosePdfSearch")?.addEventListener("click", () => toggleSearch(false));
    document.getElementById("btnPdfFindPrev")?.addEventListener("click", () => runFindStep(true));
    document.getElementById("btnPdfFindNext")?.addEventListener("click", () => runFindStep(false));

    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && this.activePaperId) {
        e.preventDefault();
        toggleSearch(true);
      }
    });

    let findTimer = null;
    this.findInput?.addEventListener("input", () => {
      clearTimeout(findTimer);
      findTimer = setTimeout(() => {
        const query = this.findInput.value.trim();
        this.eventBus.dispatch("find", {
          source: window,
          type: "",
          query,
          phraseSearch: true,
          caseSensitive: false,
          highlightAll: true,
          findPrevious: false,
        });
      }, 200);
    });

    this.findInput?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        this.eventBus.dispatch("find", {
          source: window,
          type: "again",
          query: this.findInput.value.trim(),
          phraseSearch: true,
          caseSensitive: false,
          highlightAll: true,
          findPrevious: e.shiftKey,
        });
      } else if (e.key === "Escape") {
        toggleSearch(false);
      }
    });

    document.getElementById("btnPdfQuickSummary")?.addEventListener("click", () => {
      if (this.activePaperId) {
        this.onTriggerPaperSummary?.(this.activePaperId);
      }
    });

    document.getElementById("btnReadPageAloud")?.addEventListener("click", async () => {
      if (this.activeSelectionState?.text) {
        this.onSpeakText?.(this.activeSelectionState.text);
        return;
      }
      if (!this.currentPdfDoc) return;
      const pno = this.pdfViewer.currentPageNumber || 1;
      const page = await this.currentPdfDoc.getPage(pno);
      const tc = await page.getTextContent();
      const joined = cleanSelectedPdfText(tc.items.map((it) => it.str || "").join(" "));
      if (joined) {
        this.onToast?.(`${pno}페이지 본문을 읽어드립니다.`);
        this.onSpeakText?.(joined.slice(0, 2200));
      }
    });
  }

  _syncZoomLabel(scaleNum) {
    const pct = `${Math.round(scaleNum * 100)}%`;
    let customOpt = this.zoomSelect.querySelector('option[data-custom="1"]');
    if (!customOpt) {
      customOpt = document.createElement("option");
      customOpt.dataset.custom = "1";
      this.zoomSelect.appendChild(customOpt);
    }
    customOpt.value = String(scaleNum);
    customOpt.textContent = pct;
    this.zoomSelect.value = String(scaleNum);
  }

  _bindSelectionEvents() {
    this.viewerContainer.addEventListener("mouseup", (e) => {
      if (
        this.selectionMenu.contains(e.target) ||
        this.inlineCard.contains(e.target)
      ) {
        return;
      }
      setTimeout(() => this._evaluateTextSelection(), 20);
    });

    document.addEventListener("mousedown", (e) => {
      if (
        !this.selectionMenu.classList.contains("hidden") &&
        !this.selectionMenu.contains(e.target)
      ) {
        this.selectionMenu.classList.add("hidden");
      }
    });

    this.selectionMenu.querySelectorAll("[data-sel-action]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this._executeSelectionAction(btn.dataset.selAction);
      });
    });

    // Quick 5-color Liner swatch click
    this.selectionMenu.querySelectorAll("[data-quick-hl]").forEach((sw) => {
      sw.addEventListener("click", async (e) => {
        e.stopPropagation();
        const color = sw.dataset.quickHl || "#fff176";
        await this._executeSelectionAction("highlight", color);
      });
    });

    document.addEventListener("keydown", (e) => {
      const tag = (document.activeElement?.tagName || "").toUpperCase();
      const inEditable =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        document.activeElement?.isContentEditable;

      if (e.key === "Escape") {
        // Do not dismiss inline AI card when a modal backdrop is open on top
        if (document.querySelector(".modal-backdrop:not(.hidden)")) return;
        this.selectionMenu.classList.add("hidden");
        this.closeInlineAiCard();
        return;
      }

      if (!this.activeSelectionState?.text || inEditable) return;
      if (
        document.getElementById("pdfPane")?.classList.contains("hidden") ||
        document.querySelector(".modal-backdrop:not(.hidden)")
      ) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "l") {
        e.preventDefault();
        this._executeSelectionAction("add_to_chat");
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === "e") {
          e.preventDefault();
          this._executeSelectionAction("explain");
        } else if (k === "t") {
          e.preventDefault();
          this._executeSelectionAction("translate");
        } else if (k === "h") {
          e.preventDefault();
          this._executeSelectionAction("highlight");
        } else if (k === "c") {
          e.preventDefault();
          this._executeSelectionAction("comment");
        } else if (k === "r") {
          e.preventDefault();
          this._executeSelectionAction("speak");
        }
      }
    });
  }

  _evaluateTextSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      this.activeSelectionState = null;
      this.selectionMenu.classList.add("hidden");
      return;
    }

    const range = sel.getRangeAt(0);
    if (!this.viewerEl.contains(range.commonAncestorContainer)) {
      return;
    }

    const cleanedText = cleanSelectedPdfText(sel.toString());
    if (!cleanedText || cleanedText.length < 2) {
      this.activeSelectionState = null;
      this.selectionMenu.classList.add("hidden");
      return;
    }

    let anchorNode = range.endContainer;
    if (anchorNode.nodeType === Node.TEXT_NODE) anchorNode = anchorNode.parentElement;
    let pageDiv = anchorNode?.closest?.(".page");
    if (!pageDiv) {
      let startNode = range.startContainer;
      if (startNode.nodeType === Node.TEXT_NODE) startNode = startNode.parentElement;
      pageDiv = startNode?.closest?.(".page");
    }
    if (!pageDiv) return;

    const pageNumber = parseInt(pageDiv.dataset.pageNumber || "1", 10);

    const pageRectsMap = {};
    this.viewerEl.querySelectorAll(".page").forEach((pEl) => {
      if (range.intersectsNode(pEl)) {
        const pNum = parseInt(pEl.dataset.pageNumber || "1", 10);
        const rList = extractNormalizedPageRects(range, pEl);
        if (rList.length) {
          pageRectsMap[pNum] = rList;
        }
      }
    });

    const clientRects = Array.from(range.getClientRects()).filter((r) => r.width > 1);
    const firstRect = clientRects[0] || range.getBoundingClientRect();
    const lastRect =
      clientRects[clientRects.length - 1] || range.getBoundingClientRect();
    const containerRect = this.viewerContainer.getBoundingClientRect();

    const relX =
      lastRect.left - containerRect.left + this.viewerContainer.scrollLeft;
    const relTopY =
      firstRect.top - containerRect.top + this.viewerContainer.scrollTop;
    const relBottomY =
      lastRect.bottom - containerRect.top + this.viewerContainer.scrollTop;

    this.activeSelectionState = {
      text: cleanedText,
      pageNumber,
      rects: pageRectsMap[pageNumber] || [],
      pageRectsMap,
      relX,
      relTopY,
      relBottomY,
    };

    const menuW = 196;
    const menuH = 264;
    const maxLeft =
      this.viewerContainer.scrollLeft + this.viewerContainer.clientWidth - menuW - 14;
    const menuLeft = Math.max(
      this.viewerContainer.scrollLeft + 12,
      Math.min(relX, maxLeft)
    );
    const viewportBottom =
      this.viewerContainer.scrollTop + this.viewerContainer.clientHeight;
    let menuTop = relBottomY + 8;
    if (menuTop + menuH > viewportBottom - 10 && relTopY - menuH - 8 > this.viewerContainer.scrollTop + 6) {
      menuTop = relTopY - menuH - 8;
    }

    this.selectionMenu.style.left = `${menuLeft}px`;
    this.selectionMenu.style.top = `${menuTop}px`;
    this.selectionMenu.classList.remove("hidden");
  }

  async _executeSelectionAction(action, highlightColor = "#fff176") {
    const selState = this.activeSelectionState;
    if (!selState || !selState.text) return;
    this.selectionMenu.classList.add("hidden");

    if (action === "add_to_chat") {
      this.onAddQuoteToChat?.(selState.text, selState.pageNumber);
    } else if (action === "explain") {
      await this._openInlineAiCard("explain", selState);
    } else if (action === "translate") {
      await this._openInlineAiCard("translate", selState);
    } else if (action === "highlight") {
      const pageEntries = Object.entries(selState.pageRectsMap || {});
      if (pageEntries.length > 1) {
        for (const [pStr, rList] of pageEntries) {
          await this.createAnnotation({
            page_number: parseInt(pStr, 10),
            kind: "highlight",
            color: highlightColor,
            selected_text: selState.text,
            note: "",
            rects: rList,
          });
        }
      } else {
        await this.createAnnotation({
          page_number: selState.pageNumber,
          kind: "highlight",
          color: highlightColor,
          selected_text: selState.text,
          note: "",
          rects: selState.rects,
        });
      }
      window.getSelection()?.removeAllRanges();
      this.onToast?.("하이라이트가 저장되었습니다.");
    } else if (action === "comment") {
      this.onOpenCommentModal?.(selState);
    } else if (action === "speak") {
      this.onSpeakText?.(selState.text);
    }
  }

  _bindInlineCardEvents() {
    document.getElementById("btnInlineClose")?.addEventListener("click", () => {
      this.closeInlineAiCard();
    });
    this.btnDismissFloat?.addEventListener("click", () => {
      this.closeInlineAiCard();
      window.getSelection()?.removeAllRanges();
    });

    document.getElementById("btnInlineSpeak")?.addEventListener("click", () => {
      if (this.lastInlineAnswerPlain) {
        this.onSpeakText?.(this.lastInlineAnswerPlain);
      }
    });

    document.getElementById("btnInlineSendChat")?.addEventListener("click", () => {
      if (this.pinnedInlineSelection?.text) {
        this.onAddQuoteToChat?.(
          this.pinnedInlineSelection.text,
          this.pinnedInlineSelection.pageNumber
        );
      }
    });

    document.getElementById("btnInlinePin")?.addEventListener("click", async () => {
      if (!this.pinnedInlineSelection || !this.lastInlineAnswerPlain) return;
      await this.createAnnotation({
        page_number: this.pinnedInlineSelection.pageNumber,
        kind: "pinned_ai",
        color: "#b3e5fc",
        selected_text: this.pinnedInlineSelection.text,
        note: this.lastInlineAnswerPlain,
        rects: this.pinnedInlineSelection.rects,
      });
      this.onToast?.("해설을 이 페이지 주석으로 고정했습니다.");
    });

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origLeft = 0;
    let origTop = 0;

    this.inlineCardHeader.addEventListener("mousedown", (e) => {
      if (e.target.closest("button")) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      origLeft = parseFloat(this.inlineCard.style.left || "0");
      origTop = parseFloat(this.inlineCard.style.top || "0");
      e.preventDefault();
    });

    document.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      this.inlineCard.style.left = `${Math.max(8, origLeft + dx)}px`;
      this.inlineCard.style.top = `${Math.max(8, origTop + dy)}px`;
    });

    document.addEventListener("mouseup", () => {
      dragging = false;
    });
  }

  async _openInlineAiCard(mode, selState) {
    if (this.inlineAbortController) {
      this.inlineAbortController.abort();
    }
    if (this.inlineTypeTimer) {
      clearInterval(this.inlineTypeTimer);
      this.inlineTypeTimer = null;
    }
    this.inlineAbortController = new AbortController();

    this.pinnedInlineSelection = selState;
    this._refreshAllPageOverlays();

    if (this.inlineModeIcon) {
      this.inlineModeIcon.innerHTML =
        mode === "translate" ? SVG_TRANSLATE_OUTLINE : SVG_BULB_OUTLINE;
    }
    this.inlineTextEl.innerHTML = "";
    this.inlineFollowupsWrap.classList.add("hidden");
    this.inlineFollowupsList.innerHTML = "";
    this.inlineLoading.classList.remove("hidden");
    this.btnDismissFloat?.classList.remove("hidden");
    this.lastInlineAnswerPlain = "";

    const cardW = Math.min(442, this.viewerContainer.clientWidth - 28);
    const maxLeft =
      this.viewerContainer.scrollLeft + this.viewerContainer.clientWidth - cardW - 14;
    const left = Math.max(
      this.viewerContainer.scrollLeft + 14,
      Math.min(selState.relX - 24, maxLeft)
    );
    const top = selState.relBottomY + 10;

    this.inlineCard.style.left = `${left}px`;
    this.inlineCard.style.top = `${top}px`;
    this.inlineCard.classList.remove("hidden");

    const { provider, model_family, think_level } = this.getModelConfig
      ? this.getModelConfig()
      : {};

    let targetMd = "";
    let shownLen = 0;
    let streamDone = false;
    let doneFollowups = [];

    const finalizeInlineCard = () => {
      if (this.inlineTypeTimer) {
        clearInterval(this.inlineTypeTimer);
        this.inlineTypeTimer = null;
      }
      this.lastInlineAnswerPlain = stripMarkupForPlainPrompt(targetMd);
      this.inlineTextEl.innerHTML = renderAcademicMarkdown(targetMd, {
        isStreaming: false,
      });
      if (doneFollowups.length > 0) {
        this.inlineFollowupsWrap.classList.remove("hidden");
        this.inlineFollowupsList.innerHTML = "";
        doneFollowups.forEach((q) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "followup-card-btn";
          b.innerHTML = renderFollowupLabelHtml(q);
          b.addEventListener("click", () => {
            this.onAskInChat?.(
              stripMarkupForPlainPrompt(q),
              selState.text,
              selState.pageNumber
            );
          });
          this.inlineFollowupsList.appendChild(b);
        });
      }
    };

    const ensureTypeTimer = () => {
      if (this.inlineTypeTimer) return;
      this.inlineTypeTimer = window.setInterval(() => {
        if (shownLen < targetMd.length) {
          const remaining = targetMd.length - shownLen;
          const step = remaining > 180 ? 5 : 3;
          shownLen = Math.min(targetMd.length, shownLen + step);
          this.inlineTextEl.innerHTML = renderAcademicMarkdown(
            targetMd.slice(0, shownLen),
            { isStreaming: true }
          );
        } else if (streamDone) {
          finalizeInlineCard();
        }
      }, 24);
    };

    try {
      const resp = await fetch("/api/inline/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          selected_text: selState.text,
          page_number: selState.pageNumber,
          paper_id: this.activePaperId,
          provider,
          model_family,
          think_level,
        }),
        signal: this.inlineAbortController.signal,
      });

      if (!resp.ok || !resp.body) {
        throw new Error(`HTTP ${resp.status}`);
      }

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
            this.inlineLoading.classList.add("hidden");
            targetMd += evt.text;
            ensureTypeTimer();
          } else if (evt.type === "error") {
            this.inlineLoading.classList.add("hidden");
            this.inlineTextEl.textContent = evt.message || "오류가 발생했습니다.";
          } else if (evt.type === "done") {
            this.inlineLoading.classList.add("hidden");
            targetMd = evt.body || targetMd;
            doneFollowups = evt.followups || [];
            streamDone = true;
            if (shownLen >= targetMd.length) {
              finalizeInlineCard();
            } else {
              ensureTypeTimer();
            }
          }
        }
      }
    } catch (err) {
      if (err.name !== "AbortError") {
        this.inlineLoading.classList.add("hidden");
        this.inlineTextEl.textContent = `해설 요청 실패: ${err.message}`;
      }
    }
  }

  closeInlineAiCard() {
    if (this.inlineTypeTimer) {
      clearInterval(this.inlineTypeTimer);
      this.inlineTypeTimer = null;
    }
    if (this.inlineAbortController) {
      this.inlineAbortController.abort();
      this.inlineAbortController = null;
    }
    this.inlineCard.classList.add("hidden");
    this.btnDismissFloat?.classList.add("hidden");
    this.pinnedInlineSelection = null;
    this._refreshAllPageOverlays();
  }

  async openPaper(paperMeta) {
    if (!paperMeta || !paperMeta.id) return;

    if (!this.openTabs.some((t) => t.id === paperMeta.id)) {
      this.openTabs.push({
        id: paperMeta.id,
        title: paperMeta.title || paperMeta.filename,
        filename: paperMeta.filename,
      });
    }

    const switching = this.activePaperId !== paperMeta.id;
    this.activePaperId = paperMeta.id;
    this._renderTabs();

    this.closeInlineAiCard();
    this.guidedParagraphFocus = null;
    this.activeSelectionState = null;
    this.selectionMenu?.classList.add("hidden");

    if (!switching && this.currentPdfDoc) {
      this._refreshAllPageOverlays();
      return;
    }

    if (this.loadingTask) {
      try {
        await this.loadingTask.destroy();
      } catch {}
    }

    this.loadingTask = pdfjsLib.getDocument({
      url: `/api/papers/${paperMeta.id}/pdf`,
      cMapUrl: "/vendor/pdfjs/cmaps/",
      cMapPacked: true,
      standardFontDataUrl: "/vendor/pdfjs/standard_fonts/",
      enableXfa: true,
    });

    this.currentPdfDoc = await this.loadingTask.promise;
    this.pdfViewer.setDocument(this.currentPdfDoc);
    this.linkService.setDocument(this.currentPdfDoc, null);

    await this.reloadAnnotations();
  }

  _renderTabs() {
    this.tabsListEl.innerHTML = "";
    this.openTabs.forEach((tab) => {
      const el = document.createElement("div");
      el.className = `pdf-tab ${tab.id === this.activePaperId ? "active" : ""}`;
      el.innerHTML = `
        <span class="pdf-badge-icon">PDF</span>
        <span class="pdf-tab-title" title="${escapeHtml(tab.title)}">${escapeHtml(tab.title)}</span>
        <button type="button" class="pdf-tab-close" title="탭 닫기">✕</button>
      `;
      el.addEventListener("click", (e) => {
        if (e.target.closest(".pdf-tab-close")) return;
        this.openPaper(tab);
      });
      el.querySelector(".pdf-tab-close")?.addEventListener("click", (e) => {
        e.stopPropagation();
        this.closeTab(tab.id);
      });
      this.tabsListEl.appendChild(el);
    });
  }

  _clearViewerDocumentAndOverlays() {
    this.closeInlineAiCard();
    this.guidedParagraphFocus = null;
    this.activeSelectionState = null;
    this.selectionMenu?.classList.add("hidden");
    if (this.findWrap && !this.findWrap.classList.contains("hidden")) {
      this.findWrap.classList.add("hidden");
      if (this.findInput) this.findInput.value = "";
      if (this.findCountEl) this.findCountEl.textContent = "";
    }
    if (this.loadingTask) {
      try {
        this.loadingTask.destroy();
      } catch {}
      this.loadingTask = null;
    }
    this.currentPdfDoc = null;
    this.annotations = [];
    try {
      this.pdfViewer?.setDocument(null);
      this.linkService?.setDocument(null, null);
    } catch {}
  }

  closeTab(paperId, onAllClosed) {
    this.openTabs = this.openTabs.filter((t) => t.id !== paperId);
    if (this.openTabs.length === 0) {
      this.activePaperId = null;
      this._clearViewerDocumentAndOverlays();
      this._renderTabs();
      document.getElementById("pdfPane")?.classList.add("hidden");
      document.getElementById("splitResizer")?.classList.add("hidden");
      document.getElementById("workspaceSplit")?.classList.remove("pdf-open", "pdf-maximized");
      document.getElementById("btnToggleArtifactsCompact")?.classList.add("hidden");
      document.getElementById("threadSideCards")?.classList.remove("floating-open");
      onAllClosed?.();
      this.onAllTabsClosed?.();
      return;
    }
    if (this.activePaperId === paperId) {
      this.openPaper(this.openTabs[this.openTabs.length - 1]);
    } else {
      this._renderTabs();
    }
  }

  async resetAndClose({ silent = true } = {}) {
    this._clearViewerDocumentAndOverlays();
    this.openTabs = [];
    this.activePaperId = null;
    this._renderTabs();
    document.getElementById("pdfPane")?.classList.add("hidden");
    document.getElementById("splitResizer")?.classList.add("hidden");
    document.getElementById("workspaceSplit")?.classList.remove("pdf-open", "pdf-maximized");
    document.getElementById("btnToggleArtifactsCompact")?.classList.add("hidden");
    document.getElementById("threadSideCards")?.classList.remove("floating-open");
    document.getElementById("annotationsSidebar")?.classList.add("hidden");
    document.getElementById("btnToggleAnnotationsSidebar")?.classList.remove("active");
    if (!silent) {
      this.onAllTabsClosed?.();
    }
  }

  async syncThreadPapers(papers = [], preferredActiveId = null) {
    const validPapers = Array.isArray(papers) ? papers.filter((p) => p && p.id) : [];
    const pdfPaneEl = document.getElementById("pdfPane");
    const isPaneVisible = pdfPaneEl && !pdfPaneEl.classList.contains("hidden");

    if (validPapers.length === 0) {
      await this.resetAndClose({ silent: true });
      return;
    }

    if (!isPaneVisible) {
      // Keep pane closed (respecting v1.0.1 non-auto-open behavior), but purge stale tab/doc context from prior thread
      this._clearViewerDocumentAndOverlays();
      this.openTabs = [];
      this.activePaperId = null;
      this._renderTabs();
      return;
    }

    // Pane is already visible -> sync tabs strictly to this thread's papers and open preferred active paper
    this.openTabs = validPapers.map((p) => ({
      id: p.id,
      title: p.title || p.filename,
      filename: p.filename,
    }));
    const target =
      validPapers.find((p) => p.id === preferredActiveId) || validPapers[0];
    await this.openPaper(target);
  }

  scrollToPage(pageNumber) {
    if (!this.currentPdfDoc) return;
    const p = Math.max(1, Math.min(this.pdfViewer.pagesCount || 1, Number(pageNumber) || 1));
    this.pdfViewer.currentPageNumber = p;
  }

  focusParagraph(paragraph) {
    if (!paragraph || !this.currentPdfDoc) return;
    this.guidedParagraphFocus = paragraph;
    const pageNum = Number(paragraph.page) || 1;
    this.scrollToPage(pageNum);

    setTimeout(() => {
      this._refreshAllPageOverlays();
      const firstBox = (paragraph.bboxes || [])[0];
      const pageDiv = this.viewerEl.querySelector(`.page[data-page-number="${pageNum}"]`);
      if (firstBox && pageDiv) {
        const targetOffsetTop = pageDiv.offsetTop + firstBox.top * pageDiv.clientHeight - 90;
        this.viewerContainer.scrollTo({
          top: Math.max(0, targetOffsetTop),
          behavior: "smooth",
        });
      }
    }, 110);
  }

  async reloadAnnotations() {
    if (!this.activePaperId) return;
    try {
      const resp = await fetch(`/api/papers/${this.activePaperId}/annotations`);
      this.annotations = resp.ok ? await resp.json() : [];
    } catch {
      this.annotations = [];
    }
    this._refreshAllPageOverlays();
    this._renderAnnotationsSidebar();
  }

  async createAnnotation(payload) {
    if (!this.activePaperId) return null;
    const resp = await fetch(`/api/papers/${this.activePaperId}/annotations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (resp.ok) {
      const created = await resp.json();
      this.annotations.push(created);
      this._refreshAllPageOverlays();
      this._renderAnnotationsSidebar();
      return created;
    }
    return null;
  }

  async deleteAnnotation(annId) {
    await fetch(`/api/annotations/${annId}`, { method: "DELETE" });
    this.annotations = this.annotations.filter((a) => a.id !== annId);
    this._refreshAllPageOverlays();
    this._renderAnnotationsSidebar();
  }

  _refreshAllPageOverlays() {
    this.viewerEl.querySelectorAll(".page").forEach((pageDiv) => {
      const pNum = parseInt(pageDiv.dataset.pageNumber || "0", 10);
      if (pNum > 0) {
        this._renderOverlaysForPage(pNum, pageDiv);
      }
    });
  }

  _renderOverlaysForPage(pageNumber, pageDiv) {
    let layer = pageDiv.querySelector(".scholinar-overlay-layer");
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "scholinar-overlay-layer";
      pageDiv.appendChild(layer);
    }
    layer.innerHTML = "";

    if (this.guidedParagraphFocus?.bboxes) {
      this.guidedParagraphFocus.bboxes
        .filter((b) => Number(b.page) === pageNumber)
        .forEach((b) => {
          const box = document.createElement("div");
          box.className = "guided-para-focus-box";
          box.style.left = `${Math.max(0, b.left * 100 - 0.6)}%`;
          box.style.top = `${Math.max(0, b.top * 100 - 0.4)}%`;
          box.style.width = `${Math.min(100, b.width * 100 + 1.2)}%`;
          box.style.height = `${Math.min(100, b.height * 100 + 0.8)}%`;
          layer.appendChild(box);
        });
    }

    if (this.pinnedInlineSelection?.pageRectsMap?.[pageNumber]) {
      this.pinnedInlineSelection.pageRectsMap[pageNumber].forEach((r) => {
        const el = document.createElement("div");
        el.className = "hl-active-selection-rect";
        el.style.left = `${r.left * 100}%`;
        el.style.top = `${r.top * 100}%`;
        el.style.width = `${r.width * 100}%`;
        el.style.height = `${r.height * 100}%`;
        layer.appendChild(el);
      });
    }

    const pageAnns = this.annotations.filter((a) => a.page_number === pageNumber);
    pageAnns.forEach((ann) => {
      const isPulsing = this.pulsingAnnotationId && ann.id === this.pulsingAnnotationId;
      (ann.rects || []).forEach((r, idx) => {
        const el = document.createElement("div");
        el.className = isPulsing ? "hl-rect hl-pulse" : "hl-rect";
        el.dataset.annId = ann.id || "";
        el.style.background = ann.color || "#fff176";
        el.style.left = `${r.left * 100}%`;
        el.style.top = `${r.top * 100}%`;
        el.style.width = `${r.width * 100}%`;
        el.style.height = `${r.height * 100}%`;
        layer.appendChild(el);

        if (idx === 0 && ann.note) {
          const badge = document.createElement("div");
          badge.className = "hl-comment-badge";
          badge.textContent = ann.kind === "pinned_ai" ? "✦" : "✎";
          badge.title = ann.note;
          badge.style.left = `${Math.min(96, (r.left + r.width) * 100 + 0.4)}%`;
          badge.style.top = `${Math.max(0, r.top * 100 - 0.5)}%`;
          badge.addEventListener("click", () => {
            document.getElementById("annotationsSidebar")?.classList.remove("hidden");
            document.getElementById("btnToggleAnnotationsSidebar")?.classList.add("active");
          });
          layer.appendChild(badge);
        }
      });
    });
  }

  _renderAnnotationsSidebar() {
    if (!this.annotationsListEl) return;
    if (!this.annotations.length) {
      this.annotationsListEl.innerHTML = `<p class="empty-hint" style="padding:8px;">PDF 본문을 드래그해 하이라이트(H), 댓글(C), 또는 해설 고정(핀 아이콘)을 추가해 보세요.</p>`;
      return;
    }

    this.annotationsListEl.innerHTML = "";
    this.annotations.forEach((ann) => {
      const card = document.createElement("div");
      card.className = "ann-card";
      const kindLabel =
        ann.kind === "pinned_ai"
          ? "고정된 AI 해설"
          : ann.kind === "comment"
          ? "댓글 메모"
          : "하이라이트";
      card.innerHTML = `
        <div class="ann-card-top">
          <span>${kindLabel} · ${ann.page_number}p</span>
          <button type="button" class="thread-del-btn" style="opacity:1;" title="삭제">✕</button>
        </div>
        <div class="ann-quote" style="border-left-color: ${escapeHtml(ann.color || "#fff176")}">${escapeHtml(ann.selected_text)}</div>
        ${ann.note ? `<div class="ann-note">${escapeHtml(ann.note)}</div>` : ""}
      `;
      card.addEventListener("click", (e) => {
        if (e.target.closest(".thread-del-btn")) return;
        this.scrollToPage(ann.page_number);
        this.pulsingAnnotationId = ann.id;
        setTimeout(() => {
          this._refreshAllPageOverlays();
          const firstRect = (ann.rects || [])[0];
          const pageDiv = this.viewerEl.querySelector(
            `.page[data-page-number="${ann.page_number}"]`
          );
          if (firstRect && pageDiv) {
            const targetTop =
              pageDiv.offsetTop + firstRect.top * pageDiv.clientHeight - 100;
            this.viewerContainer.scrollTo({
              top: Math.max(0, targetTop),
              behavior: "smooth",
            });
          }
          setTimeout(() => {
            if (this.pulsingAnnotationId === ann.id) {
              this.pulsingAnnotationId = null;
              this._refreshAllPageOverlays();
            }
          }, 1250);
        }, 120);
      });
      card.querySelector(".thread-del-btn")?.addEventListener("click", (e) => {
        e.stopPropagation();
        this.deleteAnnotation(ann.id);
      });
      this.annotationsListEl.appendChild(card);
    });
  }
}
