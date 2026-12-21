import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export class ScholinarStore {
  constructor(userDataDir) {
    this.userDataDir = userDataDir;
    this.papersDir = path.join(userDataDir, "papers");
    this.dbPath = path.join(userDataDir, "scholinar-store.json");
    fs.mkdirSync(this.papersDir, { recursive: true });

    this.state = {
      papers: [],
      threads: [],
      messages: [],
      annotations: [],
      artifacts: [],
      settings: {
        provider: "agy", // 'agy' | 'gemini_api'
        agy_path: "",
        gemini_api_key: "",
        model_family: "gemini-4-neon",
        think_level: "low",
        api_model: "gemini-2.5-flash",
        api_think_level: "low",
        citation_style: "APA", // 'APA' | 'IEEE' | 'MLA' | 'Chicago' | 'BibTeX'
        response_lang: "ko_en", // 'ko_en' | 'ko_only' | 'en'
        reading_depth: "liner_standard", // 'liner_standard' | 'deep_math'
        fast_inline: true,
        auto_think_routing: true,
        auto_index_paper: true,
        user_initial: "배",
      },
    };
    this._load();
  }

  _load() {
    if (!fs.existsSync(this.dbPath)) {
      this._save();
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.dbPath, "utf8"));
      this.state = {
        papers: Array.isArray(parsed.papers) ? parsed.papers : [],
        threads: Array.isArray(parsed.threads) ? parsed.threads : [],
        messages: Array.isArray(parsed.messages) ? parsed.messages : [],
        annotations: Array.isArray(parsed.annotations) ? parsed.annotations : [],
        artifacts: Array.isArray(parsed.artifacts) ? parsed.artifacts : [],
        settings: {
          provider: "agy",
          agy_path: "",
          gemini_api_key: "",
          model_family: "gemini-4-neon",
          think_level: "low",
          api_model: "gemini-2.5-flash",
          api_think_level: "low",
          citation_style: "APA",
          response_lang: "ko_en",
          reading_depth: "liner_standard",
          fast_inline: true,
          auto_think_routing: true,
          auto_index_paper: true,
          user_initial: "배",
          ...(parsed.settings && typeof parsed.settings === "object" ? parsed.settings : {}),
        },
      };
      this._deduplicateExistingPapers();
    } catch (err) {
      console.error("[ScholinarStore] Failed to parse store, starting clean:", err);
    }
  }

  _deduplicateExistingPapers() {
    const seen = new Map(); // key -> keptPaperId
    const idRemap = new Map(); // duplicateId -> keptPaperId
    let changed = false;

    const kept = [];
    for (const p of this.state.papers) {
      let hash = p.content_hash || "";
      if (!hash && p.file_path && fs.existsSync(p.file_path)) {
        try {
          hash = crypto.createHash("sha256").update(fs.readFileSync(p.file_path)).digest("hex");
          p.content_hash = hash;
          changed = true;
        } catch {}
      }
      const dedupeKey = hash || `${(p.title || "").trim().toLowerCase()}::${p.page_count || 0}`;
      if (seen.has(dedupeKey)) {
        const canonicalId = seen.get(dedupeKey);
        idRemap.set(p.id, canonicalId);
        // Clean up duplicate PDF file on disk if distinct from canonical
        const canonicalPaper = kept.find((x) => x.id === canonicalId);
        if (p.file_path && canonicalPaper && p.file_path !== canonicalPaper.file_path) {
          try {
            if (fs.existsSync(p.file_path)) fs.unlinkSync(p.file_path);
          } catch {}
        }
        changed = true;
      } else {
        seen.set(dedupeKey, p.id);
        kept.push(p);
      }
    }

    if (idRemap.size > 0) {
      this.state.papers = kept;
      for (const th of this.state.threads) {
        if (th.active_paper_id && idRemap.has(th.active_paper_id)) {
          th.active_paper_id = idRemap.get(th.active_paper_id);
        }
        if (Array.isArray(th.paper_ids)) {
          const mapped = th.paper_ids.map((id) => idRemap.get(id) || id);
          th.paper_ids = [...new Set(mapped)];
        }
      }
      for (const ann of this.state.annotations) {
        if (ann.paper_id && idRemap.has(ann.paper_id)) {
          ann.paper_id = idRemap.get(ann.paper_id);
        }
      }
      for (const msg of this.state.messages) {
        if (msg.paper_id && idRemap.has(msg.paper_id)) {
          msg.paper_id = idRemap.get(msg.paper_id);
        }
      }
    }

    if (changed) {
      this._save();
    }
  }

  getSettings() {
    return { ...this.state.settings };
  }

  updateSettings(patch = {}) {
    const allowed = [
      "provider",
      "agy_path",
      "gemini_api_key",
      "model_family",
      "think_level",
      "api_model",
      "api_think_level",
      "citation_style",
      "response_lang",
      "reading_depth",
      "fast_inline",
      "auto_think_routing",
      "auto_index_paper",
      "user_initial",
    ];
    for (const k of allowed) {
      if (patch[k] !== undefined) {
        this.state.settings[k] = patch[k];
      }
    }
    this._save();
    return this.getSettings();
  }

  _save() {
    const tmp = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state), "utf8");
    fs.renameSync(tmp, this.dbPath);
  }

  createPaper({
    id = crypto.randomUUID(),
    title,
    authors = "",
    year = "",
    filename,
    file_path,
    content_hash = "",
    page_count = 0,
    full_text = "",
    paragraphs = [],
    sections = [],
    paper_brief = "",
    paper_brief_status = "idle",
    paper_brief_updated_at = 0,
  }) {
    const now = Date.now() / 1000;
    const record = {
      id,
      title,
      authors,
      year,
      filename,
      file_path,
      content_hash,
      page_count,
      full_text,
      paragraphs,
      sections,
      paper_brief,
      paper_brief_status,
      paper_brief_updated_at,
      created_at: now,
    };
    this.state.papers.unshift(record);
    this._save();
    return this.getPaper(id, false);
  }

  updatePaperBrief(paperId, { paper_brief, paper_brief_status } = {}) {
    const found = this.state.papers.find((p) => p.id === paperId);
    if (!found) return null;
    if (paper_brief !== undefined) {
      found.paper_brief = paper_brief;
    }
    if (paper_brief_status !== undefined) {
      found.paper_brief_status = paper_brief_status;
    }
    found.paper_brief_updated_at = Date.now() / 1000;
    this._save();
    return this.getPaper(paperId, false);
  }

  findPaperByHash(contentHash) {
    if (!contentHash) return null;
    const found = this.state.papers.find((p) => p.content_hash === contentHash);
    return found ? this.getPaper(found.id, false) : null;
  }

  deletePaper(paperId) {
    const target = this.state.papers.find((p) => p.id === paperId);
    if (!target) return false;
    this.state.papers = this.state.papers.filter((p) => p.id !== paperId);
    this.state.annotations = this.state.annotations.filter((a) => a.paper_id !== paperId);
    for (const th of this.state.threads) {
      if (th.active_paper_id === paperId) {
        th.active_paper_id = null;
      }
      if (Array.isArray(th.paper_ids)) {
        th.paper_ids = th.paper_ids.filter((id) => id !== paperId);
      }
    }
    if (target.file_path && target.file_path.startsWith(this.papersDir)) {
      try {
        if (fs.existsSync(target.file_path)) fs.unlinkSync(target.file_path);
      } catch {}
    }
    this._save();
    return true;
  }

  getPaper(paperId, includeText = true) {
    const found = this.state.papers.find((p) => p.id === paperId);
    if (!found) return null;
    const briefStatus =
      found.paper_brief_status || (found.paper_brief ? "ready" : "idle");
    const hasBrief = Boolean(found.paper_brief);
    if (includeText) {
      return {
        ...found,
        paper_brief: found.paper_brief || "",
        paper_brief_status: briefStatus,
        has_paper_brief: hasBrief,
      };
    }
    const { full_text, paragraphs, paper_brief, ...lite } = found;
    return {
      ...lite,
      paper_brief_status: briefStatus,
      has_paper_brief: hasBrief,
      paragraph_count: Array.isArray(paragraphs) ? paragraphs.length : 0,
    };
  }

  findPaperByFilePath(originalSourceHashOrName) {
    return this.state.papers.find((p) => p.filename === originalSourceHashOrName) || null;
  }

  listPapers() {
    return [...this.state.papers]
      .sort((a, b) => b.created_at - a.created_at)
      .map((p) => ({
        id: p.id,
        title: p.title,
        authors: p.authors,
        year: p.year,
        filename: p.filename,
        page_count: p.page_count,
        paper_brief_status: p.paper_brief_status || (p.paper_brief ? "ready" : "idle"),
        has_paper_brief: Boolean(p.paper_brief),
        created_at: p.created_at,
      }));
  }

  createThread(title = "논문 속독", activePaperId = null) {
    const now = Date.now() / 1000;
    const id = crypto.randomUUID();
    const thread = {
      id,
      title,
      active_paper_id: activePaperId,
      paper_ids: activePaperId ? [activePaperId] : [],
      current_paragraph_idx: -1,
      agy_conversation_id: null,
      created_at: now,
      updated_at: now,
    };
    this.state.threads.unshift(thread);
    this._save();
    return this.getThread(id);
  }

  getThread(threadId) {
    const th = this.state.threads.find((t) => t.id === threadId);
    if (!th) return null;
    const messages = this.state.messages
      .filter((m) => m.thread_id === threadId)
      .sort((a, b) => a.created_at - b.created_at);
    const artifacts = this.state.artifacts
      .filter((a) => a.thread_id === threadId)
      .sort((a, b) => b.created_at - a.created_at);
    const papers = (th.paper_ids || [])
      .map((pid) => this.getPaper(pid, false))
      .filter(Boolean);
    return {
      ...th,
      messages,
      artifacts,
      papers,
    };
  }

  listThreads() {
    if (this.state.threads.length === 0) {
      return [this.createThread("논문 속독")];
    }
    return [...this.state.threads].sort((a, b) => b.updated_at - a.updated_at);
  }

  updateThread(
    threadId,
    { title, active_paper_id, add_paper_id, current_paragraph_idx } = {}
  ) {
    const th = this.state.threads.find((t) => t.id === threadId);
    if (!th) return null;
    if (title !== undefined && title !== null) th.title = title;
    if (active_paper_id !== undefined && active_paper_id !== null) {
      th.active_paper_id = active_paper_id;
      if (!th.paper_ids.includes(active_paper_id)) {
        th.paper_ids.push(active_paper_id);
      }
    }
    if (add_paper_id && !th.paper_ids.includes(add_paper_id)) {
      th.paper_ids.push(add_paper_id);
    }
    if (current_paragraph_idx !== undefined && current_paragraph_idx !== null) {
      th.current_paragraph_idx = current_paragraph_idx;
    }
    th.updated_at = Date.now() / 1000;
    this._save();
    return this.getThread(threadId);
  }

  deleteThread(threadId) {
    this.state.threads = this.state.threads.filter((t) => t.id !== threadId);
    this.state.messages = this.state.messages.filter((m) => m.thread_id !== threadId);
    this.state.artifacts = this.state.artifacts.filter((a) => a.thread_id !== threadId);
    this._save();
  }

  addMessage({
    thread_id,
    role,
    content,
    thinking = "",
    paper_id = null,
    citations = [],
    followups = [],
    meta = {},
  }) {
    const now = Date.now() / 1000;
    const msg = {
      id: crypto.randomUUID(),
      thread_id,
      role,
      content,
      thinking,
      paper_id,
      citations,
      followups,
      meta,
      created_at: now,
    };
    this.state.messages.push(msg);
    const th = this.state.threads.find((t) => t.id === thread_id);
    if (th) th.updated_at = now;
    this._save();
    return msg;
  }

  listAnnotations(paperId) {
    return this.state.annotations
      .filter((a) => a.paper_id === paperId)
      .sort((a, b) =>
        a.page_number !== b.page_number
          ? a.page_number - b.page_number
          : a.created_at - b.created_at
      );
  }

  addAnnotation({
    paper_id,
    page_number,
    kind = "highlight",
    color = "#fde047",
    selected_text,
    note = "",
    rects = [],
  }) {
    const ann = {
      id: crypto.randomUUID(),
      paper_id,
      page_number,
      kind,
      color,
      selected_text,
      note,
      rects,
      created_at: Date.now() / 1000,
    };
    this.state.annotations.push(ann);
    this._save();
    return ann;
  }

  updateAnnotation(annId, { note, color }) {
    const ann = this.state.annotations.find((a) => a.id === annId);
    if (!ann) return null;
    if (note !== undefined) ann.note = note;
    if (color !== undefined && color !== null) ann.color = color;
    this._save();
    return ann;
  }

  deleteAnnotation(annId) {
    this.state.annotations = this.state.annotations.filter((a) => a.id !== annId);
    this._save();
  }

  addArtifact({ thread_id, paper_id = null, kind, title, content }) {
    const art = {
      id: crypto.randomUUID(),
      thread_id,
      paper_id,
      kind,
      title,
      content,
      created_at: Date.now() / 1000,
    };
    this.state.artifacts.unshift(art);
    this._save();
    return art;
  }

  deleteArtifact(artId) {
    this.state.artifacts = this.state.artifacts.filter((a) => a.id !== artId);
    this._save();
  }
}
