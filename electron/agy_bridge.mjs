import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const SANDBOX_CWD = path.join(os.tmpdir(), "scholinar_agy_sandbox");
fs.mkdirSync(SANDBOX_CWD, { recursive: true });

// Keep safely below Linux MAX_ARG_STRLEN (131,072 bytes) & Windows CreateProcess limit
const MAX_PROMPT_BYTES = process.platform === "win32" ? 28_000 : 105_000;

export const AGY_MODEL_FAMILIES = [
  {
    id: "gemini-4-neon",
    label: "Gemini 4 Neon",
    thinks: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "gemini-4-carbon",
    label: "Gemini 4 Carbon",
    thinks: ["low", "medium", "high"],
  },
  {
    id: "gemini-helium",
    label: "Gemini Helium",
    thinks: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    thinks: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "claude-sonnet-5-5",
    label: "Claude Sonnet 5.5",
    thinks: ["low", "medium", "high"],
  },
  {
    id: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    thinks: ["low", "medium", "high"],
  },
];

export const GEMINI_API_MODELS = [
  {
    id: "gemini-2.5-flash",
    label: "Gemini 2.5 Flash",
    thinks: ["off", "low", "medium", "high"],
  },
  {
    id: "gemini-2.5-pro",
    label: "Gemini 2.5 Pro",
    thinks: ["low", "medium", "high"],
  },
  {
    id: "gemini-2.5-flash-lite",
    label: "Gemini 2.5 Flash-Lite",
    thinks: ["off", "low", "medium"],
  },
];

export const THINK_LEVEL_LABELS = {
  off: "Off (끄기)",
  low: "Low (빠름)",
  medium: "Medium (균형)",
  high: "High (깊음)",
  xhigh: "XHigh (최대)",
};

const API_THINK_BUDGETS = {
  off: 0,
  low: 1024,
  medium: 8192,
  high: 24576,
  xhigh: 24576,
};

let pendingManualLoginProc = null;

export function findAgyBinary(customPath = "") {
  const isWin = process.platform === "win32";
  const exe = isWin ? "agy.exe" : "agy";
  const home = os.homedir();

  const candidates = [
    customPath && customPath.trim(),
    process.env.AGY_BIN,
    path.join(home, ".gemini", "bin", exe),
    path.join(home, ".local", "bin", exe),
    ...(isWin
      ? [
          path.join(process.env.LOCALAPPDATA || "", "Programs", "antigravity", exe),
          path.join(process.env.LOCALAPPDATA || "", "gemini", "bin", exe),
        ]
      : ["/usr/local/bin/agy", "/usr/bin/agy"]),
  ].filter(Boolean);

  for (const c of candidates) {
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {}
  }

  const pathDirs = (process.env.PATH || "").split(path.delimiter);
  for (const d of pathDirs) {
    const p = path.join(d, exe);
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return null;
}

function buildAgyEnv() {
  const binDir = path.join(os.homedir(), ".gemini", "bin");
  const localBinDir = path.join(os.homedir(), ".local", "bin");
  return {
    ...process.env,
    PATH: `${binDir}${path.delimiter}${localBinDir}${path.delimiter}${process.env.PATH || ""}`,
  };
}

function execFileAsync(bin, args, timeoutMs = 12000) {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { cwd: SANDBOX_CWD, env: buildAgyEnv(), timeout: timeoutMs },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err ? err.code || 1 : 0,
          stdout: String(stdout || ""),
          stderr: String(stderr || ""),
        });
      }
    );
  });
}

export async function checkAgyAuthStatus(customPath = "", { includeUsage = true } = {}) {
  const agyBin = findAgyBinary(customPath);
  if (!agyBin) {
    return {
      installed: false,
      logged_in: false,
      agy_path: "",
      usage_lines: [],
      usage_items: [],
      message: "Antigravity CLI(agy)가 설치되어 있지 않습니다. Gemini API 키를 사용하거나 agy를 설치해 주세요.",
    };
  }

  // Fast local check first: ~/.gemini/antigravity-cli/jetski_state.pbtxt exists when logged in
  const jetskiStatePath = path.join(os.homedir(), ".gemini", "antigravity-cli", "jetski_state.pbtxt");
  let loggedIn = false;
  if (!includeUsage && fs.existsSync(jetskiStatePath) && fs.statSync(jetskiStatePath).size > 16) {
    loggedIn = true;
  } else {
    const st = await execFileAsync(agyBin, ["login", "--status"], 6000);
    loggedIn = st.ok;
  }

  let usageLines = [];
  let usageItems = [];
  if (loggedIn && includeUsage) {
    const u = await execFileAsync(agyBin, ["usage"], 10000);
    if (u.ok && u.stdout.trim()) {
      usageLines = u.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("⠋") && !l.startsWith("⠙"));

      for (const ln of usageLines) {
        const cols = ln.split(/\t+/).map((c) => c.trim()).filter(Boolean);
        if (cols.length >= 3) {
          const pctMatch = cols[2].match(/(\d+)/);
          usageItems.push({
            group: cols[0],
            window: cols[1],
            remaining_text: cols[2],
            remaining_pct: pctMatch ? Number(pctMatch[1]) : null,
            reset_iso: cols[3] || "",
          });
        }
      }
    }
  }

  return {
    installed: true,
    logged_in: loggedIn,
    agy_path: agyBin,
    usage_lines: usageLines,
    usage_items: usageItems,
    message: loggedIn
      ? "로컬 Antigravity 계정에 로그인되어 있습니다."
      : "Antigravity 로그인이 필요합니다.",
  };
}

export function startAgyBrowserLogin(customPath = "") {
  const agyBin = findAgyBinary(customPath);
  if (!agyBin) {
    return Promise.resolve({
      ok: false,
      message: "Antigravity CLI(agy)를 찾을 수 없습니다.",
    });
  }

  return new Promise((resolve) => {
    const child = spawn(agyBin, ["login"], {
      cwd: SANDBOX_CWD,
      env: buildAgyEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });

    let out = "";
    let err = "";
    let resolved = false;
    const finish = (payload) => {
      if (resolved) return;
      resolved = true;
      resolve(payload);
    };

    child.stdout.on("data", (d) => {
      out += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      err += d.toString("utf8");
    });

    // If process stays open waiting for browser callback, return auth URL early so UI stays responsive
    const timer = setTimeout(() => {
      const mUrl = (out + "\n" + err).match(/https?:\/\/[^\s"'<>]+/);
      finish({
        ok: true,
        pending: true,
        auth_url: mUrl ? mUrl[0] : "",
        message: "브라우저에서 Antigravity 로그인을 완료한 뒤 [상태 새로고침]을 눌러주세요.",
      });
    }, 3000);

    child.on("exit", (code) => {
      clearTimeout(timer);
      finish({
        ok: code === 0,
        pending: false,
        message:
          code === 0
            ? "Antigravity 로그인이 완료되었습니다."
            : (err || out || "로그인에 실패했습니다.").trim(),
      });
    });
  });
}

export function startAgyManualCodeLogin(customPath = "") {
  const agyBin = findAgyBinary(customPath);
  if (!agyBin) {
    return Promise.resolve({
      ok: false,
      message: "Antigravity CLI(agy)를 찾을 수 없습니다.",
    });
  }

  if (pendingManualLoginProc) {
    try {
      pendingManualLoginProc.kill();
    } catch {}
    pendingManualLoginProc = null;
  }

  return new Promise((resolve) => {
    const child = spawn(agyBin, ["login", "--no-browser"], {
      cwd: SANDBOX_CWD,
      env: buildAgyEnv(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    pendingManualLoginProc = child;

    let buf = "";
    let resolved = false;
    const finish = (payload) => {
      if (resolved) return;
      resolved = true;
      resolve(payload);
    };

    const inspect = (chunk) => {
      buf += chunk.toString("utf8");
      const mUrl = buf.match(/https?:\/\/[^\s"'<>]+/);
      if (mUrl) {
        finish({
          ok: true,
          auth_url: mUrl[0],
          message: "아래 링크에서 Google 로그인 후 발급된 인증 코드를 입력해 주세요.",
        });
      }
    };

    child.stdout.on("data", inspect);
    child.stderr.on("data", inspect);

    const timer = setTimeout(() => {
      finish({
        ok: false,
        message: buf.trim() || "로그인 URL을 가져오는 시간이 초과되었습니다.",
      });
    }, 8000);

    child.on("exit", (code) => {
      clearTimeout(timer);
      if (pendingManualLoginProc === child) pendingManualLoginProc = null;
      finish({
        ok: code === 0,
        message: code === 0 ? "이미 로그인되어 있습니다." : buf.trim() || "로그인 프로세스가 종료되었습니다.",
      });
    });
  });
}

export function submitAgyManualAuthCode(authCode) {
  if (!pendingManualLoginProc || pendingManualLoginProc.killed) {
    return Promise.resolve({
      ok: false,
      message: "진행 중인 인증 세션이 없습니다. [인증 URL 발급]을 먼저 눌러주세요.",
    });
  }

  return new Promise((resolve) => {
    const child = pendingManualLoginProc;
    let out = "";
    const onData = (d) => {
      out += d.toString("utf8");
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);

    const timer = setTimeout(() => {
      resolve({
        ok: true,
        message: "인증 코드를 전달했습니다. [상태 새로고침]으로 로그인 완료를 확인해 주세요.",
      });
    }, 6000);

    child.once("exit", (code) => {
      clearTimeout(timer);
      if (pendingManualLoginProc === child) pendingManualLoginProc = null;
      resolve({
        ok: code === 0,
        message:
          code === 0
            ? "Antigravity 인증이 완료되었습니다!"
            : out.trim() || "인증 코드가 유효하지 않거나 만료되었습니다.",
      });
    });

    child.stdin.write(`${String(authCode || "").trim()}\n`);
    child.stdin.end();
  });
}

export async function logoutAgy(customPath = "") {
  const agyBin = findAgyBinary(customPath);
  if (!agyBin) return { ok: false, message: "agy를 찾을 수 없습니다." };
  const res = await execFileAsync(agyBin, ["logout"], 8000);
  return {
    ok: res.ok,
    message: res.ok ? "Antigravity에서 로그아웃했습니다." : (res.stderr || res.stdout).trim(),
  };
}

export async function testGeminiApiKey(apiKey) {
  const key = String(apiKey || "").trim();
  if (!key) {
    return { ok: false, message: "Gemini API 키를 입력해 주세요." };
  }
  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?pageSize=5&key=${encodeURIComponent(key)}`
    );
    if (resp.ok) {
      return { ok: true, message: "Gemini API 키 연결이 확인되었습니다." };
    }
    const errJson = await resp.json().catch(() => ({}));
    return {
      ok: false,
      message: errJson?.error?.message || `API 인증 실패 (HTTP ${resp.status})`,
    };
  } catch (err) {
    return { ok: false, message: `네트워크 오류: ${err.message}` };
  }
}

export function resolveAgyModelId(modelFamily, thinkLevel) {
  const fam =
    AGY_MODEL_FAMILIES.find((f) => f.id === modelFamily) || AGY_MODEL_FAMILIES[0];
  let level = String(thinkLevel || "low").toLowerCase();
  if (!fam.thinks.includes(level)) {
    // Clamp gracefully (e.g., 'off' -> 'low', 'xhigh' on carbon -> 'high')
    if (level === "off") level = fam.thinks[0];
    else if (level === "xhigh") level = fam.thinks[fam.thinks.length - 1];
    else level = fam.thinks[0];
  }
  return `${fam.id}-${level}`;
}

export async function getFullEngineStatus(settings = {}, { includeUsage = false } = {}) {
  const agyStatus = await checkAgyAuthStatus(settings.agy_path || "", { includeUsage });
  const effectiveKey =
    (settings.gemini_api_key || "").trim() ||
    (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();

  return {
    provider: settings.provider || (agyStatus.logged_in ? "agy" : effectiveKey ? "gemini_api" : "agy"),
    agy: agyStatus,
    gemini_api_configured: Boolean(effectiveKey),
    gemini_api_key_masked: effectiveKey
      ? `${effectiveKey.slice(0, 6)}••••••${effectiveKey.slice(-4)}`
      : "",
    settings: {
      provider: settings.provider || "agy",
      agy_path: settings.agy_path || "",
      model_family: settings.model_family || "gemini-4-neon",
      think_level: settings.think_level || "low",
      api_model: settings.api_model || "gemini-2.5-flash",
      api_think_level: settings.api_think_level || "low",
      citation_style: settings.citation_style || "APA",
      response_lang: settings.response_lang || "ko_en",
      reading_depth: settings.reading_depth || "liner_standard",
      fast_inline: settings.fast_inline !== false,
      auto_think_routing: settings.auto_think_routing !== false,
      auto_index_paper: settings.auto_index_paper !== false,
      user_initial: settings.user_initial || "배",
    },
    agy_models: AGY_MODEL_FAMILIES,
    api_models: GEMINI_API_MODELS,
    think_labels: THINK_LEVEL_LABELS,
  };
}

function truncatePromptUtf8(prompt, maxBytes = MAX_PROMPT_BYTES) {
  const buf = Buffer.from(prompt, "utf8");
  if (buf.length <= maxBytes) return prompt;
  return buf.subarray(0, maxBytes).toString("utf8") + "\n\n[...지면 관계상 이후 원문 생략...]";
}

function computeSafeStreamEnd(accumulated) {
  // Only hold back trailing characters if they could be a partial prefix of "---FOLLOWUPS---"
  // Otherwise emit 100% of arrived tokens with 0ms holdback delay!
  const marker = "---FOLLOWUPS---";
  const maxCheck = Math.min(marker.length - 1, accumulated.length);
  for (let len = maxCheck; len >= 1; len--) {
    if (marker.startsWith(accumulated.slice(-len))) {
      return accumulated.length - len;
    }
  }
  return accumulated.length;
}

export function splitBodyAndFollowups(fullText) {
  if (!fullText.includes("---FOLLOWUPS---")) {
    return { body: fullText.trim(), followups: [] };
  }
  const idx = fullText.indexOf("---FOLLOWUPS---");
  const body = fullText.slice(0, idx).trim();
  const rawFups = fullText.slice(idx + "---FOLLOWUPS---".length).trim();
  const followups = rawFups
    .split(/\r?\n/)
    .map((ln) => ln.trim().replace(/^(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 4);
  return { body, followups };
}

/**
 * @typedef {Object} AiModelOptions
 * @property {Record<string, any>} [settings]
 * @property {string} [modelFamily]
 * @property {string} [thinkLevel]
 * @property {string} [provider]
 * @property {AbortSignal} [signal]
 */

/**
 * Unified streaming dispatcher supporting BOTH:
 * 1) Antigravity CLI (`provider === 'agy'`) with separate model_family + think_level
 * 2) Direct Gemini REST API (`provider === 'gemini_api'`) with user API key + thinkingConfig
 * @param {string} prompt
 * @param {AiModelOptions} [options]
 */
export async function* streamAiModel(
  prompt,
  { settings = {}, modelFamily, thinkLevel, provider, signal } = {}
) {
  const safePrompt = truncatePromptUtf8(prompt);
  const chosenProvider = provider || settings.provider || "agy";
  const chosenThink = thinkLevel || (chosenProvider === "gemini_api" ? settings.api_think_level : settings.think_level) || "low";

  if (chosenProvider === "gemini_api") {
    const apiKey =
      (settings.gemini_api_key || "").trim() ||
      (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
    if (!apiKey) {
      yield {
        type: "error",
        message:
          "Gemini API 키가 입력되지 않았습니다. 우측 상단 [🔑 로그인 / 설정]에서 API 키를 입력하거나 로컬 Antigravity 로그인으로 전환해 주세요.",
      };
      return;
    }
    const apiModel = modelFamily || settings.api_model || "gemini-2.5-flash";
    yield* streamGeminiRestApi(safePrompt, apiKey, apiModel, chosenThink, signal);
    return;
  }

  // Provider: Antigravity CLI (`agy`)
  const agyBin = findAgyBinary(settings.agy_path || "");
  if (!agyBin) {
    const fallbackKey =
      (settings.gemini_api_key || "").trim() ||
      (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
    if (fallbackKey) {
      yield* streamGeminiRestApi(
        safePrompt,
        fallbackKey,
        settings.api_model || "gemini-2.5-flash",
        settings.api_think_level || "medium",
        signal
      );
      return;
    }
    yield {
      type: "error",
      message:
        "로컬 Antigravity CLI(agy)를 찾을 수 없습니다. 우측 상단 [🔑 로그인 / 설정]에서 Gemini API 키를 입력하거나 Antigravity CLI를 설치해 주세요.",
    };
    return;
  }

  const resolvedModelId = resolveAgyModelId(
    modelFamily || settings.model_family || "gemini-4-neon",
    chosenThink
  );
  const startedAt = Date.now();
  yield { type: "reasoning_start", model: resolvedModelId, think_level: chosenThink };

  const args = [
    "--output-format",
    "stream-json",
    "--disable-slash-commands",
    "--model",
    resolvedModelId,
    `--print=${safePrompt}`,
  ];

  const child = spawn(agyBin, args, {
    cwd: SANDBOX_CWD,
    stdio: ["ignore", "pipe", "pipe"],
    env: buildAgyEnv(),
  });

  let aborted = Boolean(signal?.aborted);
  if (signal) {
    signal.addEventListener(
      "abort",
      () => {
        aborted = true;
        try {
          child.kill("SIGTERM");
        } catch {}
      },
      { once: true }
    );
  }

  let stderrBuf = "";
  child.stderr.on("data", (chunk) => {
    stderrBuf += chunk.toString("utf8");
  });

  const rl = readline.createInterface({
    input: child.stdout,
    crlfDelay: Infinity,
  });

  let accumulated = "";
  let followupsMarkerSeen = false;
  let emittedBodyLen = 0;
  let thinkingTokens = 0;
  let agyConvId = "";

  try {
    for await (const rawLine of rl) {
      const line = rawLine.trim();
      if (!line || !line.startsWith("{")) continue;

      let evt;
      try {
        evt = JSON.parse(line);
      } catch {
        continue;
      }

      if (evt.event === "init") {
        agyConvId = evt.conversation_id || "";
      } else if (evt.event === "step_update") {
        const su = evt.step_update || {};
        if (su.step_type === "agent_response") {
          const thoughtDelta = su.thinking_delta || su.thought_delta || "";
          if (thoughtDelta) {
            yield { type: "thinking_delta", text: thoughtDelta };
          }

          const delta = su.text_delta || "";
          if (delta) {
            if (emittedBodyLen === 0) {
              yield {
                type: "reasoning_done",
                elapsed: Number(((Date.now() - startedAt) / 1000).toFixed(1)),
              };
            }
            accumulated += delta;

            if (!followupsMarkerSeen) {
              const markerIdx = accumulated.indexOf("---FOLLOWUPS---");
              if (markerIdx !== -1) {
                followupsMarkerSeen = true;
                const newChunk = accumulated.slice(emittedBodyLen, markerIdx);
                if (newChunk) {
                  emittedBodyLen += newChunk.length;
                  yield { type: "delta", text: newChunk };
                }
              } else {
                const safeEnd = Math.max(emittedBodyLen, computeSafeStreamEnd(accumulated));
                if (safeEnd > emittedBodyLen) {
                  const newChunk = accumulated.slice(emittedBodyLen, safeEnd);
                  emittedBodyLen = safeEnd;
                  yield { type: "delta", text: newChunk };
                }
              }
            }
          }

          if (su.usage?.thinking_tokens) {
            thinkingTokens = su.usage.thinking_tokens;
          }
        }
      } else if (evt.event === "result") {
        const res = evt.result || {};
        if (res.status === "ERROR") {
          const rawErr = res.error || stderrBuf.trim() || "Antigravity 모델 오류가 발생했습니다.";
          yield { type: "error", message: rawErr };
          return;
        }
        if (!accumulated && res.response) {
          accumulated = res.response;
        }
      }
      if (aborted || signal?.aborted) {
        break;
      }
    }

    if (aborted || signal?.aborted) {
      const { body } = splitBodyAndFollowups(accumulated);
      yield {
        type: "aborted",
        partial_body: body,
        elapsed: Number(((Date.now() - startedAt) / 1000).toFixed(1)),
        thinking_tokens: thinkingTokens,
        agy_conversation_id: agyConvId,
      };
      return;
    }

    if (!accumulated && stderrBuf.trim()) {
      yield { type: "error", message: stderrBuf.trim() };
      return;
    }

    if (!followupsMarkerSeen) {
      const markerIdx = accumulated.indexOf("---FOLLOWUPS---");
      const endPos = markerIdx !== -1 ? markerIdx : accumulated.length;
      if (endPos > emittedBodyLen) {
        yield { type: "delta", text: accumulated.slice(emittedBodyLen, endPos) };
      }
    }

    const { body, followups } = splitBodyAndFollowups(accumulated);
    yield {
      type: "done",
      body,
      followups,
      elapsed: Number(((Date.now() - startedAt) / 1000).toFixed(1)),
      thinking_tokens: thinkingTokens,
      agy_conversation_id: agyConvId,
    };
  } finally {
    try {
      child.kill();
    } catch {}
  }
}

/**
 * @param {string} prompt
 * @param {AiModelOptions} [opts]
 * @returns {Promise<string>}
 */
export async function collectAiModel(prompt, opts = {}) {
  let finalBody = "";
  const chunks = [];
  for await (const ev of streamAiModel(prompt, opts)) {
    if (ev.type === "delta") chunks.push(ev.text);
    else if (ev.type === "done") finalBody = ev.body || chunks.join("");
  }
  return finalBody || chunks.join("");
}

async function* streamGeminiRestApi(prompt, apiKey, modelId, thinkLevel, signal) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    modelId
  )}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;

  const started = Date.now();
  yield { type: "reasoning_start", model: modelId, think_level: thinkLevel };

  const budget = API_THINK_BUDGETS[thinkLevel] ?? 8192;
  const bodyObj = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      thinkingConfig: {
        thinkingBudget: budget,
        includeThoughts: budget > 0,
      },
    },
  };

  let resp;
  try {
    resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bodyObj),
      signal,
    });
  } catch (err) {
    if (signal?.aborted || err?.name === "AbortError") {
      yield {
        type: "aborted",
        partial_body: "",
        elapsed: Number(((Date.now() - started) / 1000).toFixed(1)),
        thinking_tokens: 0,
      };
      return;
    }
    yield { type: "error", message: `Gemini API 네트워크 오류: ${err.message}` };
    return;
  }

  if (!resp.ok || !resp.body) {
    const errText = await resp.text().catch(() => "");
    yield {
      type: "error",
      message: `Gemini API 오류 (HTTP ${resp.status}): ${errText.slice(0, 260)}`,
    };
    return;
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let accumulated = "";
  let followupsMarkerSeen = false;
  let emittedBodyLen = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (signal?.aborted) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || "";

      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const payload = line.slice(6).trim();
        if (!payload || payload === "[DONE]") continue;
        try {
          const obj = JSON.parse(payload);
          const parts = obj?.candidates?.[0]?.content?.parts || [];
          for (const part of parts) {
            if (part.thought && part.text) {
              yield { type: "thinking_delta", text: part.text };
            } else if (part.text) {
              if (emittedBodyLen === 0) {
                yield {
                  type: "reasoning_done",
                  elapsed: Number(((Date.now() - started) / 1000).toFixed(1)),
                };
              }
              accumulated += part.text;
              if (!followupsMarkerSeen) {
                const markerIdx = accumulated.indexOf("---FOLLOWUPS---");
                if (markerIdx !== -1) {
                  followupsMarkerSeen = true;
                  const chunk = accumulated.slice(emittedBodyLen, markerIdx);
                  if (chunk) {
                    emittedBodyLen += chunk.length;
                    yield { type: "delta", text: chunk };
                  }
                } else {
                  const safeEnd = Math.max(emittedBodyLen, computeSafeStreamEnd(accumulated));
                  if (safeEnd > emittedBodyLen) {
                    const chunk = accumulated.slice(emittedBodyLen, safeEnd);
                    emittedBodyLen = safeEnd;
                    yield { type: "delta", text: chunk };
                  }
                }
              }
            }
          }
        } catch {}
      }
    }
  } catch (err) {
    if (signal?.aborted || err?.name === "AbortError") {
      const { body } = splitBodyAndFollowups(accumulated);
      yield {
        type: "aborted",
        partial_body: body,
        elapsed: Number(((Date.now() - started) / 1000).toFixed(1)),
        thinking_tokens: 0,
      };
      return;
    }
    yield { type: "error", message: `Gemini API 스트리밍 오류: ${err.message}` };
    return;
  }

  if (signal?.aborted) {
    const { body } = splitBodyAndFollowups(accumulated);
    yield {
      type: "aborted",
      partial_body: body,
      elapsed: Number(((Date.now() - started) / 1000).toFixed(1)),
      thinking_tokens: 0,
    };
    return;
  }

  if (!followupsMarkerSeen) {
    const markerIdx = accumulated.indexOf("---FOLLOWUPS---");
    const endPos = markerIdx !== -1 ? markerIdx : accumulated.length;
    if (endPos > emittedBodyLen) {
      yield { type: "delta", text: accumulated.slice(emittedBodyLen, endPos) };
    }
  }

  const { body, followups } = splitBodyAndFollowups(accumulated);
  yield {
    type: "done",
    body,
    followups,
    elapsed: Number(((Date.now() - started) / 1000).toFixed(1)),
    thinking_tokens: 0,
    agy_conversation_id: "",
  };
}
