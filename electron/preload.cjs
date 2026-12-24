const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("scholinarDesktop", {
  isDesktop: true,
  platform: process.platform,

  /** Open native OS PDF file picker and ingest selected PDF(s) directly */
  pickAndIngestPdfs: (threadId) =>
    ipcRenderer.invoke("desktop:pick-and-ingest-pdfs", { threadId }),

  /** Ingest dropped File paths directly via Electron webUtils */
  ingestDroppedFiles: (files, threadId) => {
    const filePaths = [];
    for (const f of files) {
      try {
        const p = webUtils.getPathForFile(f);
        if (p) filePaths.push(p);
      } catch {}
    }
    if (!filePaths.length) return Promise.resolve(null);
    return ipcRenderer.invoke("desktop:ingest-paths", { filePaths, threadId });
  },

  /** Open native OS Save Dialog to export Markdown note or SVG mindmap */
  saveArtifactFile: ({ defaultFilename, content }) =>
    ipcRenderer.invoke("desktop:save-artifact", { defaultFilename, content }),

  /** Open URL in default OS browser (e.g. Antigravity Google OAuth URL) */
  openExternalUrl: (url) => ipcRenderer.invoke("desktop:open-external-url", { url }),

  /** System TTS fallback (Linux speech-dispatcher / Windows SAPI) */
  speakSystem: (text, isKorean) =>
    ipcRenderer.invoke("desktop:tts-speak", { text, isKorean }),
  stopSpeakSystem: () => ipcRenderer.invoke("desktop:tts-stop"),

  /** Subscribe to desktop menu shortcuts & OS file-association PDF opens */
  onMenuAction: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("desktop:menu-action", handler);
    return () => ipcRenderer.removeListener("desktop:menu-action", handler);
  },
  onExternalPaperIngested: (callback) => {
    const handler = (_event, paper) => callback(paper);
    ipcRenderer.on("desktop:external-paper-ingested", handler);
    return () => ipcRenderer.removeListener("desktop:external-paper-ingested", handler);
  },
  onPaperBriefUpdated: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("desktop:paper-brief-updated", handler);
    return () => ipcRenderer.removeListener("desktop:paper-brief-updated", handler);
  },
  onThreadUpdated: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("desktop:thread-updated", handler);
    return () => ipcRenderer.removeListener("desktop:thread-updated", handler);
  },
});
