const statusEl = document.getElementById("status");
const formatEl = document.getElementById("format");
const exportBtn = document.getElementById("exportBtn");
const exportAllBtn = document.getElementById("exportAllBtn");
const cancelBtn = document.getElementById("cancelBtn");
const pickFolderBtn = document.getElementById("pickFolderBtn");
const folderPathEl = document.getElementById("folderPath");
const folderStatusEl = document.getElementById("folderStatus");
const progressContainer = document.getElementById("progressContainer");
const progressFill = document.getElementById("progressFill");
const progressText = document.getElementById("progressText");

let directoryHandle = null;
let writtenCount = 0;
let skippedCount = 0;
let errorCount = 0;

// --- Index management ---
// index.json lives in the root destination folder and tracks exported conversation IDs

let exportIndex = {}; // { [conversationId]: { title, exported_at, create_time } }

async function loadIndex() {
  if (!directoryHandle) return {};
  try {
    const fileHandle = await directoryHandle.getFileHandle("index.json", { create: false });
    const file = await fileHandle.getFile();
    const text = await file.text();
    exportIndex = JSON.parse(text);
    return exportIndex;
  } catch {
    // File doesn't exist yet or is invalid
    exportIndex = {};
    return exportIndex;
  }
}

async function saveIndex() {
  if (!directoryHandle) return;
  try {
    const fileHandle = await directoryHandle.getFileHandle("index.json", { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(exportIndex, null, 2));
    await writable.close();
  } catch (err) {
    console.error("Failed to save index:", err);
  }
}

function addToIndex(conversation) {
  exportIndex[conversation.id] = {
    title: conversation.title,
    exported_at: new Date().toISOString(),
    create_time: conversation.create_time,
    message_count: conversation.message_count,
  };
}

function getExportedIds() {
  return new Set(Object.keys(exportIndex));
}

// --- Folder picker ---

pickFolderBtn.addEventListener("click", async () => {
  try {
    directoryHandle = await window.showDirectoryPicker({ mode: "readwrite" });
    folderPathEl.value = directoryHandle.name;

    // Load existing index
    await loadIndex();
    const count = Object.keys(exportIndex).length;
    if (count > 0) {
      folderStatusEl.textContent = `Folder selected - ${count} conversations already exported`;
    } else {
      folderStatusEl.textContent = "Folder selected - ready to export";
    }
    folderStatusEl.className = "";
  } catch (err) {
    if (err.name !== "AbortError") {
      setStatus("Could not select folder: " + err.message, "error");
    }
  }
});

// --- File system helpers ---

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function sanitizeFilename(name) {
  return name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^\.+/, "_")
    .trim()
    .slice(0, 200);
}

async function getOrCreateSubdir(parent, name) {
  return parent.getDirectoryHandle(name, { create: true });
}

async function writeConversationToFolder(conversation, format) {
  if (!directoryHandle) return;

  const date = conversation.create_time ? new Date(conversation.create_time) : null;
  const year = date ? date.getFullYear().toString() : "Unknown";
  const monthNum = date ? String(date.getMonth() + 1).padStart(2, "0") : "00";
  const monthName = date ? MONTH_NAMES[date.getMonth()] : "Unknown";
  const monthFolder = `${monthNum} - ${monthName}`;

  const yearDir = await getOrCreateSubdir(directoryHandle, year);
  const monthDir = await getOrCreateSubdir(yearDir, monthFolder);

  const title = sanitizeFilename(conversation.title || "Untitled");

  if (format === "jsonl") {
    const filename = "conversations.jsonl";
    const fileHandle = await monthDir.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable({ keepExistingData: true });
    const existingFile = await fileHandle.getFile();
    writable.seek(existingFile.size);
    await writable.write(JSON.stringify(conversation) + "\n");
    await writable.close();
  } else {
    const filename = `${title}.json`;
    const fileHandle = await monthDir.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(conversation, null, 2));
    await writable.close();
  }

  // Update index
  addToIndex(conversation);
  // Save index periodically (every 5 writes to reduce I/O)
  if (writtenCount % 5 === 0) {
    await saveIndex();
  }
}

// --- UI helpers ---

function setStatus(msg, type) {
  statusEl.textContent = msg;
  statusEl.className = type || "";
}

function showProgress(show) {
  progressContainer.style.display = show ? "block" : "none";
}

function updateProgress(current, total, message) {
  const pct = total > 0 ? Math.round((current / total) * 100) : 0;
  progressFill.style.width = pct + "%";
  progressText.textContent = message || `${current} / ${total}`;
}

function setExporting(active) {
  exportBtn.disabled = active;
  exportAllBtn.disabled = active;
  formatEl.disabled = active;
  pickFolderBtn.disabled = active;
  cancelBtn.style.display = active ? "block" : "none";
  if (!active) showProgress(false);
}

// --- Listen for messages from content script ---

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === "progress") {
    handleProgressMessage(msg);
  } else if (msg.action === "conversationData") {
    handleConversationData(msg.conversation, msg.format).then(() => {
      sendResponse({ success: true });
    });
    return true;
  } else if (msg.action === "getExportedIds") {
    // Content script asks which IDs are already exported
    sendResponse({ exportedIds: Array.from(getExportedIds()) });
    return false;
  }
});

function handleProgressMessage(msg) {
  showProgress(true);

  if (msg.phase === "auth") {
    progressFill.style.width = "0%";
    progressText.textContent = msg.message;
  } else if (msg.phase === "listing") {
    const pct = msg.total ? Math.round((msg.count / msg.total) * 100) : 10;
    progressFill.style.width = pct + "%";
    progressText.textContent = msg.message;
  } else if (msg.phase === "filtering") {
    progressText.textContent = msg.message;
  } else if (msg.phase === "extracting") {
    updateProgress(msg.current || 0, msg.total || 1, msg.message);
  } else if (msg.phase === "rate_limited") {
    progressText.textContent = msg.message;
  } else if (msg.phase === "done") {
    setExporting(false);
    setStatus(msg.message, "success");
  }

  setStatus(msg.message);
}

async function handleConversationData(conversation, format) {
  try {
    await writeConversationToFolder(conversation, format);
    writtenCount++;
  } catch (err) {
    errorCount++;
    console.error("Failed to write conversation:", conversation.title, err);
  }
}

// --- Export actions ---

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function sendToTab(action) {
  if (!directoryHandle) {
    setStatus("Please select a destination folder first.", "error");
    return;
  }

  const format = formatEl.value;

  try {
    const tab = await getActiveTab();

    if (!tab?.url?.match(/chat(gpt)?\.openai\.com|chatgpt\.com/)) {
      setStatus("Please navigate to ChatGPT first.", "error");
      return;
    }

    writtenCount = 0;
    skippedCount = 0;
    errorCount = 0;

    // Reload index before export to catch any manual changes
    await loadIndex();

    if (action === "exportAll") {
      setExporting(true);
      const existingCount = Object.keys(exportIndex).length;
      setStatus(existingCount > 0
        ? `Starting export (${existingCount} already in index, will skip)...`
        : "Starting export...");
      showProgress(true);
      progressFill.style.width = "0%";
      progressText.textContent = "Initializing...";
    } else {
      setStatus("Exporting...");
    }

    const response = await chrome.tabs.sendMessage(tab.id, { action, format });

    // Final index save
    await saveIndex();

    if (response?.error) {
      setExporting(false);
      setStatus(response.error, "error");
    } else if (response?.success) {
      setExporting(false);
      const skipped = response.skipped || 0;
      const msg = response.message +
        ` (${writtenCount} written` +
        (skipped > 0 ? `, ${skipped} skipped` : "") +
        (errorCount > 0 ? `, ${errorCount} errors` : "") +
        ")";
      setStatus(msg, "success");
    } else {
      setExporting(false);
      setStatus("No response from page. Try refreshing ChatGPT.", "error");
    }
  } catch (err) {
    setExporting(false);
    setStatus("Error: " + err.message, "error");
  }
}

exportBtn.addEventListener("click", () => sendToTab("exportCurrent"));
exportAllBtn.addEventListener("click", () => sendToTab("exportAll"));

cancelBtn.addEventListener("click", async () => {
  try {
    // Save index before cancelling so progress is preserved
    await saveIndex();
    const tab = await getActiveTab();
    await chrome.tabs.sendMessage(tab.id, { action: "cancelExport" });
    setStatus("Cancelling... progress saved to index.", "error");
  } catch (err) {
    setStatus("Could not cancel: " + err.message, "error");
  }
});
