// ChatGPT Conversation Exporter - Content Script
// Fetches conversations via ChatGPT's internal API and streams them to the popup for saving

let exportRunning = false;
let exportCancelled = false;

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "exportCurrent") {
    handleExportCurrent(request.format).then(sendResponse);
    return true;
  }
  if (request.action === "exportAll") {
    handleExportAll(request.format).then(sendResponse);
    return true;
  }
  if (request.action === "cancelExport") {
    exportCancelled = true;
    sendResponse({ success: true });
    return false;
  }
});

// --- Progress reporting ---

function sendProgress(data) {
  chrome.runtime.sendMessage({ action: "progress", ...data });
}

// Send a conversation to popup for writing to disk
function sendConversationToPopup(conversation, format) {
  return chrome.runtime.sendMessage({
    action: "conversationData",
    conversation,
    format,
  });
}

// Ask popup which conversation IDs are already exported
async function getAlreadyExportedIds() {
  try {
    const response = await chrome.runtime.sendMessage({ action: "getExportedIds" });
    return new Set(response?.exportedIds || []);
  } catch {
    return new Set();
  }
}

// --- Auth token extraction ---

function getAccessToken() {
  return fetch("/api/auth/session", { credentials: "include" })
    .then((r) => r.json())
    .then((data) => data.accessToken)
    .catch(() => null);
}

// --- API helpers ---

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const MAX_RETRIES = 8;
const BASE_DELAY_MS = 2000;
const MAX_DELAY_MS = 120000;

async function apiFetch(path, token) {
  const base = window.location.origin;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (exportCancelled) throw new Error("Cancelled");

    const res = await fetch(base + path, {
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      credentials: "include",
    });

    if (res.ok) {
      return res.json();
    }

    // Retry on 429 (Too Many Requests) and 5xx server errors
    if ((res.status === 429 || res.status >= 500) && attempt < MAX_RETRIES) {
      const retryAfter = res.headers.get("Retry-After");
      let delayMs;
      if (retryAfter) {
        // Respect server's requested wait time, add a small jitter
        delayMs = (parseInt(retryAfter, 10) || 5) * 1000 + Math.random() * 2000;
      } else {
        // Exponential backoff: 2s, 4s, 8s, 16s, 32s, 64s, 120s, 120s
        const exponential = Math.min(BASE_DELAY_MS * Math.pow(2, attempt), MAX_DELAY_MS);
        // Jitter: randomize between 50%-100% of the computed delay
        delayMs = exponential * (0.5 + Math.random() * 0.5);
      }

      sendProgress({
        phase: "rate_limited",
        message: `Rate limited (${res.status}). Waiting ${Math.round(delayMs / 1000)}s before retry ${attempt + 1}/${MAX_RETRIES}...`,
      });

      await sleep(delayMs);
      continue;
    }

    throw new Error(`API ${path} returned ${res.status}`);
  }

  throw new Error(`API ${path} failed after ${MAX_RETRIES} retries`);
}

async function fetchAllConversationList(token) {
  const allConversations = [];
  let offset = 0;
  const limit = 28;
  let total = null;

  sendProgress({ phase: "listing", message: "Fetching conversation list..." });

  while (true) {
    if (exportCancelled) break;

    const data = await apiFetch(
      `/backend-api/conversations?offset=${offset}&limit=${limit}&order=updated`,
      token
    );

    total = data.total;
    const items = data.items || [];
    allConversations.push(...items);

    sendProgress({
      phase: "listing",
      message: `Discovered ${allConversations.length}/${total || "?"} conversations...`,
      count: allConversations.length,
      total: total,
    });

    if (items.length < limit || allConversations.length >= total) break;
    offset += limit;

    // Small pause between list pages to avoid rate limiting
    await sleep(500 + Math.random() * 500);
  }

  return allConversations;
}

async function fetchConversation(id, token) {
  return apiFetch(`/backend-api/conversation/${id}`, token);
}

// --- Parse conversation into clean format ---

function parseConversation(raw) {
  const title = raw.title || "Untitled";
  const createTime = raw.create_time ? new Date(raw.create_time * 1000) : null;
  const updateTime = raw.update_time ? new Date(raw.update_time * 1000) : null;

  const messages = [];
  if (raw.mapping) {
    const nodes = raw.mapping;
    let rootId = Object.keys(nodes).find((id) => !nodes[id].parent);
    if (!rootId) rootId = Object.keys(nodes)[0];

    const visited = new Set();
    function walk(nodeId) {
      if (!nodeId || visited.has(nodeId)) return;
      visited.add(nodeId);
      const node = nodes[nodeId];
      if (!node) return;

      const msg = node.message;
      if (msg && msg.content && msg.content.parts) {
        const role = msg.author?.role;
        if (role === "user" || role === "assistant" || role === "system" || role === "tool") {
          const textParts = msg.content.parts.filter((p) => typeof p === "string");
          const text = textParts.join("\n").trim();
          if (text) {
            messages.push({
              role,
              content: text,
              timestamp: msg.create_time ? new Date(msg.create_time * 1000).toISOString() : null,
            });
          }
        }
      }

      if (node.children && node.children.length > 0) {
        for (const childId of node.children) {
          walk(childId);
        }
      }
    }
    walk(rootId);
  }

  return {
    id: raw.id || raw.conversation_id,
    title,
    create_time: createTime?.toISOString() || null,
    update_time: updateTime?.toISOString() || null,
    message_count: messages.length,
    messages,
  };
}

// --- DOM-based fallback for current conversation ---

function extractCurrentConversationDOM() {
  const title = document.title || "Untitled Conversation";
  const url = window.location.href;
  const conversationId = url.split("/c/")[1] || url.split("/").pop() || "unknown";

  const messages = [];

  const roleElements = document.querySelectorAll("[data-message-author-role]");
  if (roleElements.length > 0) {
    roleElements.forEach((el) => {
      const role = el.getAttribute("data-message-author-role");
      const contentEl = el.closest("[data-message-id]") || el.closest(".group") || el;
      const textEl = contentEl.querySelector(".markdown, .whitespace-pre-wrap, .text-message") || contentEl;
      const text = textEl?.innerText?.trim() || "";
      if (text) {
        messages.push({ role, content: text });
      }
    });
  }

  if (messages.length === 0) {
    const turns = document.querySelectorAll(
      "article, [data-testid^='conversation-turn'], .group\\/conversation-turn"
    );
    turns.forEach((turn, i) => {
      const text = turn.innerText?.trim();
      if (!text) return;
      messages.push({ role: i % 2 === 0 ? "user" : "assistant", content: text });
    });
  }

  return {
    id: conversationId,
    title,
    url,
    create_time: new Date().toISOString(),
    message_count: messages.length,
    messages,
  };
}

// --- Handlers ---

async function handleExportCurrent(format) {
  try {
    const token = await getAccessToken();
    const conversationId = window.location.pathname.split("/c/")[1] || window.location.pathname.split("/").pop();

    let convo = null;

    if (token && conversationId && conversationId !== "") {
      try {
        const raw = await fetchConversation(conversationId, token);
        convo = parseConversation(raw);
      } catch (apiErr) {
        // Fall through to DOM
      }
    }

    if (!convo || convo.messages.length === 0) {
      convo = extractCurrentConversationDOM();
    }

    if (convo.messages.length === 0) {
      return { error: "No messages found. Make sure a conversation is open." };
    }

    await sendConversationToPopup(convo, format);
    return { success: true, message: `Exported "${convo.title}" (${convo.message_count} messages).` };
  } catch (err) {
    return { error: "Failed: " + err.message };
  }
}

async function handleExportAll(format) {
  if (exportRunning) {
    return { error: "An export is already in progress." };
  }

  exportRunning = true;
  exportCancelled = false;

  try {
    // Get auth token
    sendProgress({ phase: "auth", message: "Getting auth token..." });
    const token = await getAccessToken();
    if (!token) {
      exportRunning = false;
      return { error: "Could not get auth token. Make sure you're logged into ChatGPT." };
    }

    // Fetch full conversation list (metadata only, lightweight)
    const convList = await fetchAllConversationList(token);
    if (exportCancelled) {
      exportRunning = false;
      return { success: true, message: "Export cancelled." };
    }
    if (convList.length === 0) {
      exportRunning = false;
      return { error: "No conversations found." };
    }

    // Ask popup for already-exported IDs and filter
    const exportedIds = await getAlreadyExportedIds();
    const toFetch = convList.filter((c) => !exportedIds.has(c.id));
    const skipped = convList.length - toFetch.length;

    sendProgress({
      phase: "filtering",
      message: `${convList.length} total, ${skipped} already exported, ${toFetch.length} to fetch.`,
    });

    if (toFetch.length === 0) {
      exportRunning = false;
      sendProgress({ phase: "done", message: `All ${convList.length} conversations already exported!` });
      return {
        success: true,
        message: `All ${convList.length} conversations already exported!`,
        skipped,
      };
    }

    // Fetch one at a time to stay under rate limits.
    // Pause between each request with jitter.
    let fetched = 0;
    let written = 0;
    const errors = [];
    const PAUSE_BETWEEN_MS = 1500; // base pause between fetches

    for (let i = 0; i < toFetch.length; i++) {
      if (exportCancelled) break;

      const item = toFetch[i];

      sendProgress({
        phase: "extracting",
        message: `Fetching ${i + 1}/${toFetch.length}: "${item.title || "Untitled"}" (${skipped} skipped)`,
        current: i + 1,
        total: toFetch.length,
      });

      try {
        const raw = await fetchConversation(item.id, token);
        const convo = parseConversation(raw);
        fetched++;

        try {
          await sendConversationToPopup(convo, format);
          written++;
        } catch (writeErr) {
          errors.push({ id: item.id, title: item.title, error: "Write failed: " + writeErr.message });
        }

        sendProgress({
          phase: "extracting",
          message: `Written ${written}/${toFetch.length} (${skipped} skipped, ${errors.length} errors)`,
          current: i + 1,
          total: toFetch.length,
        });
      } catch (err) {
        fetched++;
        if (err.message === "Cancelled") break;
        errors.push({ id: item.id, title: item.title, error: err.message });
      }

      // Pause between requests with jitter to avoid rate limits
      if (i < toFetch.length - 1) {
        await sleep(PAUSE_BETWEEN_MS + Math.random() * 1000);
      }
    }

    exportRunning = false;

    const msg = `Done! ${written} new conversations saved.` +
      (skipped > 0 ? ` ${skipped} already exported.` : "") +
      (errors.length > 0 ? ` ${errors.length} failed.` : "") +
      (exportCancelled ? " (cancelled early, progress saved)" : "");

    sendProgress({ phase: "done", message: msg });
    return { success: true, message: msg, skipped };
  } catch (err) {
    exportRunning = false;
    return { error: "Export failed: " + err.message };
  }
}
