import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";

const SECTION_HEADING_RE =
  /^(?:Abstract|(?:[IVXLCDM]+\.|[0-9]+(?:\.[0-9]+)*\.?)\s+[A-Z][A-Za-z0-9\s\-:,/()&]+|(?:Acknowledgments?|References|Appendix|Conclusion|Introduction|Related Work|Method(?:ology)?|Experiments?|Discussion)s?)$/i;

const ARXIV_STAMP_RE = /arXiv:\s*\d{4}\.\d{4,5}/i;
const FOOTNOTE_START_RE =
  /^(?:[1-9∗*†‡]\s*(?:Department|School|Institute|College|University|Corresponding|Equal contribution|Work done))/i;

export function normalizeAcademicText(raw) {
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

/**
 * Group raw PDF.js textContent items on a single page into visual lines,
 * then cluster lines into column-aware text blocks with bounding boxes.
 */
function buildPageBlocksFromItems(items, pageWidth, pageHeight) {
  const glyphs = [];
  for (const it of items) {
    const str = it.str || "";
    if (!str.trim()) continue;
    const tr = it.transform || [1, 0, 0, 1, 0, 0];
    // Reject rotated text items (e.g. 90-deg rotated arXiv left-margin stamp: tr[0] ~ 0, tr[1] != 0)
    if (Math.abs(tr[0]) < 0.15 && Math.abs(tr[1]) > 0.15) {
      continue;
    }
    const fontSize = Math.max(6, Math.hypot(tr[0], tr[1]) || Math.abs(it.height) || 10);
    const x0 = tr[4];
    const baselineY = pageHeight - tr[5];
    const y0 = baselineY - fontSize * 0.85;
    const w = Math.max(it.width || str.length * fontSize * 0.45, 2);
    const y1 = baselineY + fontSize * 0.22;
    glyphs.push({
      x0,
      y0,
      x1: x0 + w,
      y1,
      fontSize,
      str,
    });
  }

  if (!glyphs.length) return [];

  // Sort top-to-bottom, then left-to-right
  glyphs.sort((a, b) => (Math.abs(a.y0 - b.y0) > 3.2 ? a.y0 - b.y0 : a.x0 - b.x0));

  const midX = pageWidth * 0.5;

  // Step 1: Assemble horizontal lines (splitting across wide inter-column gaps!)
  const rawLines = [];
  for (const g of glyphs) {
    // Find an existing line at nearly the same Y that does not jump across the column gutter
    let targetLine = null;
    for (let i = rawLines.length - 1; i >= Math.max(0, rawLines.length - 6); i--) {
      const ln = rawLines[i];
      if (Math.abs(g.y0 - ln.y0) <= Math.max(3.8, ln.fontSize * 0.42)) {
        const gap = g.x0 - ln.x1;
        const crossesGutter = ln.x1 <= midX + 8 && g.x0 >= midX - 8 && gap > 12;
        if (!crossesGutter && gap < Math.max(36, ln.fontSize * 3.2)) {
          targetLine = ln;
          break;
        }
      }
    }

    if (targetLine) {
      const gap = g.x0 - targetLine.x1;
      const needsSpace =
        gap > Math.max(1.2, targetLine.fontSize * 0.14) &&
        !targetLine.text.endsWith(" ") &&
        !g.str.startsWith(" ");
      targetLine.text += (needsSpace ? " " : "") + g.str;
      targetLine.x0 = Math.min(targetLine.x0, g.x0);
      targetLine.y0 = Math.min(targetLine.y0, g.y0);
      targetLine.x1 = Math.max(targetLine.x1, g.x1);
      targetLine.y1 = Math.max(targetLine.y1, g.y1);
    } else {
      rawLines.push({
        x0: g.x0,
        y0: g.y0,
        x1: g.x1,
        y1: g.y1,
        fontSize: g.fontSize,
        text: g.str,
      });
    }
  }

  // Filter out page numbers & rotated stamp remnants
  const lines = rawLines.filter((ln) => {
    const t = ln.text.trim();
    if (!t) return false;
    if (/^\d{1,4}$/.test(t) && (ln.y0 < 44 || ln.y1 > pageHeight - 44)) return false;
    if ((ln.x1 < pageWidth * 0.09 || ln.x0 > pageWidth * 0.91) && ARXIV_STAMP_RE.test(t)) {
      return false;
    }
    return true;
  });

  // Step 2: Partition lines into reading-order column bands
  const spanningWidth = pageWidth * 0.56;
  lines.sort((a, b) => (Math.abs(a.y0 - b.y0) > 2 ? a.y0 - b.y0 : a.x0 - b.x0));

  const orderedColumnGroups = []; // arrays of lines belonging to same column stream
  let leftCol = [];
  let rightCol = [];

  const flushCols = () => {
    if (leftCol.length) {
      leftCol.sort((a, b) => a.y0 - b.y0);
      orderedColumnGroups.push(leftCol);
      leftCol = [];
    }
    if (rightCol.length) {
      rightCol.sort((a, b) => a.y0 - b.y0);
      orderedColumnGroups.push(rightCol);
      rightCol = [];
    }
  };

  for (const ln of lines) {
    const w = ln.x1 - ln.x0;
    const crossesCenter = ln.x0 < midX - 35 && ln.x1 > midX + 35;
    if (w >= spanningWidth || crossesCenter) {
      flushCols();
      orderedColumnGroups.push([ln]);
    } else if (0.5 * (ln.x0 + ln.x1) < midX) {
      leftCol.push(ln);
    } else {
      rightCol.push(ln);
    }
  }
  flushCols();

  // Step 3: Within each column stream, merge consecutive lines into paragraph blocks
  const blocks = [];
  for (const colLines of orderedColumnGroups) {
    let cur = null;
    for (const ln of colLines) {
      const t = ln.text.trim();
      const isHeading = t.length < 88 && SECTION_HEADING_RE.test(t);
      const isAbstractStart = /^Abstract\s*[—–\-:.]/i.test(t);
      const isFootnoteStart = FOOTNOTE_START_RE.test(t);

      if (!cur) {
        cur = { ...ln, lines: [t] };
        continue;
      }

      const vGap = ln.y0 - cur.y1;
      const lineH = Math.max(8, cur.fontSize);
      // Detect paragraph boundary by vertical spacing, first-line indentation, heading, or font-size jump
      const indented = ln.x0 - cur.x0 > cur.fontSize * 0.75 && cur.lines.length >= 2;
      const fontJump = Math.abs(ln.fontSize - cur.fontSize) > 1.3;
      const prevWasHeading = cur.lines.length === 1 && SECTION_HEADING_RE.test(cur.lines[0]);

      if (
        isHeading ||
        prevWasHeading ||
        isAbstractStart ||
        isFootnoteStart ||
        fontJump ||
        vGap > lineH * 0.72 ||
        indented
      ) {
        blocks.push(cur);
        cur = { ...ln, lines: [t] };
      } else {
        cur.lines.push(t);
        cur.x0 = Math.min(cur.x0, ln.x0);
        cur.y0 = Math.min(cur.y0, ln.y0);
        cur.x1 = Math.max(cur.x1, ln.x1);
        cur.y1 = Math.max(cur.y1, ln.y1);
      }
    }
    if (cur) blocks.push(cur);
  }

  return blocks.map((b) => ({
    x0: b.x0,
    y0: b.y0,
    x1: b.x1,
    y1: b.y1,
    rawText: b.lines.join("\n"),
  }));
}

export async function extractPdfStructureNode(pdfPath, fallbackTitle = "", pdfjsRootDir = "") {
  const data = new Uint8Array(fs.readFileSync(pdfPath));
  const opts = {
    data,
    disableFontFace: true,
    isEvalSupported: false,
  };
  if (pdfjsRootDir) {
    const cmapsDir = path.join(pdfjsRootDir, "cmaps");
    const fontsDir = path.join(pdfjsRootDir, "standard_fonts");
    if (fs.existsSync(cmapsDir)) {
      opts.cMapUrl = pathToFileURL(cmapsDir).href + "/";
      opts.cMapPacked = true;
    }
    if (fs.existsSync(fontsDir)) {
      opts.standardFontDataUrl = pathToFileURL(fontsDir).href + "/";
    }
  }

  const loadingTask = pdfjsLib.getDocument(opts);
  const doc = await loadingTask.promise;
  const pageCount = doc.numPages;

  let detectedTitle = "";
  let detectedAuthors = "";
  let detectedYear = "";

  try {
    const meta = await doc.getMetadata();
    detectedTitle = (meta?.info?.Title || "").trim();
    detectedAuthors = (meta?.info?.Author || "").trim();
    const cDate = meta?.info?.CreationDate || "";
    const mYr = String(cDate).match(/(20[0-3]\d|19[89]\d)/);
    if (mYr) detectedYear = mYr[1];
  } catch {}

  if (!detectedYear && fallbackTitle) {
    const mYr = fallbackTitle.match(/(20[0-3]\d|19[89]\d)/);
    if (mYr) detectedYear = mYr[1];
  }

  const rawItems = [];
  const pageTexts = [];

  for (let pno = 1; pno <= pageCount; pno++) {
    const page = await doc.getPage(pno);
    const vp = page.getViewport({ scale: 1.0 });
    const pw = vp.width || 612;
    const ph = vp.height || 792;
    const tc = await page.getTextContent();

    if (!detectedYear && pno === 1) {
      const joinedRaw = tc.items.map((i) => i.str || "").join(" ");
      const mArxiv = joinedRaw.match(/arXiv:\s*(\d{2})\d{2}\.\d{4,5}/i);
      if (mArxiv) {
        detectedYear = "20" + mArxiv[1];
      } else {
        const mYr2 = joinedRaw.slice(0, 1600).match(/\b(20[1-3]\d)\b/);
        if (mYr2) detectedYear = mYr2[1];
      }
    }

    const blocks = buildPageBlocksFromItems(tc.items, pw, ph);
    const pLines = [];

    for (const b of blocks) {
      const normTxt = normalizeAcademicText(b.rawText);
      if (!normTxt) continue;
      pLines.push(normTxt);
      rawItems.push({
        page: pno,
        text: normTxt,
        y0: b.y0,
        ph,
        bbox: {
          page: pno,
          left: Number(Math.max(0, b.x0 / pw).toFixed(4)),
          top: Number(Math.max(0, b.y0 / ph).toFixed(4)),
          width: Number(Math.min(1, (b.x1 - b.x0) / pw).toFixed(4)),
          height: Number(Math.min(1, (b.y1 - b.y0) / ph).toFixed(4)),
        },
      });
    }

    pageTexts.push(`[Page ${pno}]\n` + pLines.join("\n\n"));
  }

  await doc.destroy();

  if (!detectedTitle && rawItems.length) {
    const cands = rawItems
      .slice(0, 4)
      .filter((it) => it.page === 1 && it.text.length < 180 && !/^abstract/i.test(it.text))
      .map((it) => it.text);
    if (cands.length >= 2 && cands[0].length < 95 && cands[1].length < 95 && !cands[1].includes(",")) {
      detectedTitle = `${cands[0]} ${cands[1]}`.trim();
    } else if (cands.length) {
      detectedTitle = cands[0];
    }
  }
  if (!detectedTitle) {
    detectedTitle = fallbackTitle || path.basename(pdfPath, ".pdf");
  }

  const sections = [];
  const paragraphs = [];
  let currentSection = "표지 및 초록";
  let startedBody = false;

  for (const it of rawItems) {
    const txt = it.text;
    const pageNum = it.page;

    if (/^Abstract\s*[—–\-:.]\s*/i.test(txt)) {
      startedBody = true;
      currentSection = "초록 (Abstract)";
      sections.push({ title: currentSection, page: pageNum });
      const cleanAbs = txt.replace(/^Abstract\s*[—–\-:.]\s*/i, "").trim();
      paragraphs.push({
        index: paragraphs.length,
        page: pageNum,
        section: currentSection,
        text: cleanAbs || txt,
        bboxes: [it.bbox],
      });
      continue;
    }

    if (txt.length < 90 && SECTION_HEADING_RE.test(txt)) {
      startedBody = true;
      currentSection = txt.toLowerCase() === "abstract" ? "초록 (Abstract)" : txt;
      sections.push({ title: currentSection, page: pageNum });
      continue;
    }

    if (!startedBody) {
      if (pageNum === 1 && txt.length < 220) continue;
      startedBody = true;
    }

    if (
      pageNum === 1 &&
      it.y0 > it.ph * 0.78 &&
      (FOOTNOTE_START_RE.test(txt) ||
        /@[a-z0-9.-]+\.[a-z]{2,}|University|Department of|Corresponding author/i.test(txt))
    ) {
      continue;
    }
    if (txt.length < 35 && !txt.endsWith(".")) continue;

    const isCaption = /^(?:Fig(?:ure)?\.?|Table)\s+[IVX0-9]+/i.test(txt);

    // Stitch cross-column / cross-page mid-sentence continuations
    const prev = paragraphs[paragraphs.length - 1];
    if (
      prev &&
      !isCaption &&
      !prev._isCaption &&
      !/[.?!:”"'\])]$/.test(prev.text) &&
      /^[a-z(]/.test(txt)
    ) {
      prev.text = prev.text.endsWith("-")
        ? prev.text.slice(0, -1) + txt
        : prev.text + " " + txt;
      prev.bboxes.push(it.bbox);
    } else {
      paragraphs.push({
        index: paragraphs.length,
        page: pageNum,
        section: currentSection,
        text: txt,
        bboxes: [it.bbox],
        _isCaption: isCaption,
      });
    }
  }

  const finalParagraphs = paragraphs.map((p, idx) => {
    const copy = { ...p, index: idx };
    delete copy._isCaption;
    return copy;
  });

  if (!finalParagraphs.length && rawItems.length) {
    rawItems.forEach((it, idx) => {
      finalParagraphs.push({
        index: idx,
        page: it.page,
        section: "본문",
        text: it.text,
        bboxes: [it.bbox],
      });
    });
  }

  return {
    title: detectedTitle,
    authors: detectedAuthors,
    year: detectedYear,
    page_count: pageCount,
    full_text: pageTexts.join("\n\n"),
    paragraphs: finalParagraphs,
    sections,
  };
}
