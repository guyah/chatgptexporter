# ChatGPT Conversation Exporter

A Chrome extension that exports your ChatGPT conversations to structured JSON or JSONL files, automatically organized by date.

## Features

- **Export single or all conversations** — export the current conversation or bulk-export your entire chat history
- **Organized by date** — conversations are saved into `YYYY/MM - MonthName/` folder structure automatically
- **Incremental exports** — maintains an `index.json` to track what's already been exported, so re-runs skip duplicates
- **JSON & JSONL formats** — export as individual JSON files per conversation, or as monthly JSONL files
- **Rate limit handling** — exponential backoff with jitter to stay within ChatGPT's API limits
- **Cancellable** — cancel a bulk export at any time; progress is saved so you can resume later
- **No external servers** — everything runs locally in your browser using the File System Access API

## Installation

1. Clone or download this repository
2. Open Chrome and go to `chrome://extensions/`
3. Enable **Developer mode** (top right toggle)
4. Click **Load unpacked** and select the `chatgptexporter` folder
5. The extension icon will appear in your toolbar

## Usage

1. Navigate to [chatgpt.com](https://chatgpt.com)
2. Click the extension icon in your toolbar
3. Click **Browse** to select a destination folder on your computer
4. Choose your preferred format (JSON or JSONL)
5. Click **Export Current Conversation** or **Export All Conversations**

### Output Structure

```
your-folder/
├── index.json
├── 2024/
│   ├── 01 - January/
│   │   ├── My first chat.json
│   │   └── Another conversation.json
│   └── 06 - June/
│       └── Summer project ideas.json
└── 2025/
    └── 03 - March/
        └── Code review discussion.json
```

### Export Formats

- **JSON** — one `.json` file per conversation with pretty-printed messages
- **JSONL** — one `conversations.jsonl` file per month, with one conversation per line

Each exported conversation includes:

```json
{
  "id": "conversation-uuid",
  "title": "Conversation Title",
  "create_time": "2024-01-15T10:30:00.000Z",
  "update_time": "2024-01-15T11:45:00.000Z",
  "message_count": 12,
  "messages": [
    {
      "role": "user",
      "content": "Hello!",
      "timestamp": "2024-01-15T10:30:00.000Z"
    },
    {
      "role": "assistant",
      "content": "Hi there! How can I help you today?",
      "timestamp": "2024-01-15T10:30:01.000Z"
    }
  ]
}
```

## How It Works

The extension uses ChatGPT's internal API (`/backend-api/conversations`) to fetch conversation data, which provides complete and accurate message history. For single-conversation exports, it falls back to DOM scraping if the API isn't available.

## Permissions

- **activeTab** — to interact with the ChatGPT tab
- **scripting** — to inject the content script that communicates with ChatGPT's API

No data is sent to any external server. All processing and file writing happens locally.

## License

MIT
