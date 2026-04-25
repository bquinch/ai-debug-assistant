# AI Debug Assistant — Chrome Extension

AI-powered DevTools panel. Chat with Claude, Gemini, or a local MCP server to inspect and debug any web page using **real browser data** — DOM, network traffic, console logs, performance, storage, cookies.

---

## Features

- **Chat interface** with full Markdown rendering (headers, code blocks with syntax highlighting, lists, tables)
- **Streaming responses** — see tokens as they arrive
- **Agentic tool loop** — AI calls tools, gets results, continues reasoning automatically
- **6 toggleable tool groups**: DOM Inspector · Network Monitor · Console Logs · Performance · Storage · Cookies
- **3 AI providers**: Claude API · Gemini API · local MCP server
- **window.ai support** — Chrome's built-in Gemini Nano (no API key)
- **MCP server integration** — plug in Claude Code or any MCP-compatible server
- DevTools panel **and** Chrome Side Panel views

---

## Quick Start

### 1. Generate icons & load extension

```bash
cd ai-debug-assistant
python3 scripts/generate-icons.py
```

Then in Chrome:
1. Open `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** → select the `ai-debug-assistant` folder

### 2. Configure an AI provider

Click the extension icon → **Settings ⚙️**, or open `chrome://extensions` → Details → Extension options.

#### Claude (recommended)

1. Get API key at [console.anthropic.com](https://console.anthropic.com)
2. Paste key → select model → **Test** → **Save**

Recommended model for debugging: `claude-opus-4-7` (most capable) or `claude-sonnet-4-6` (faster, cheaper).

#### Gemini

1. Get API key at [aistudio.google.com](https://aistudio.google.com)
2. Paste key → select model → **Test** → **Save**

#### window.ai (no key needed)

Requires Chrome Dev/Canary with these flags enabled:
- `chrome://flags/#prompt-api-for-gemini-nano`
- `chrome://flags/#optimization-guide-on-device-model`

Note: window.ai does not support tool calls — debug tools disabled in this mode.

### 3. Open the panel

**Option A — DevTools panel:**
1. Open DevTools (`F12` or `Cmd+Option+I`)
2. Click the **"AI Debug"** tab

**Option B — Side Panel:**
- Click the extension icon in the toolbar → **Open Side Panel**

### 4. Enable tools & chat

Toggle tools in the left sidebar, then ask anything:

> "Why is the checkout button not responding?"
> "What network requests are failing?"
> "Show me all elements with class `error`"
> "What's the LCP score on this page?"

---

## Connecting Claude Code as MCP server

Claude Code can expose its tools (file system, bash, etc.) to the extension over HTTP.

```bash
# In a terminal, from your project directory:
npx supergateway --port 3000 --outputTransport streamableHttp --stdio "claude mcp serve"
```

Then in Settings:
- Provider: **MCP Server**
- URL: `http://localhost:3000`
- Click **Test** to verify

The extension fetches the tool list on connect and forwards tool calls to Claude Code. You still need a Claude or Gemini API key as the chat model — configure that provider too and select it as primary.

---

## Available Tools

| Group | Tools |
|-------|-------|
| **DOM Inspector** | `get_page_html` · `inspect_element` · `find_elements` · `get_computed_styles` · `get_accessibility_tree` |
| **Network Monitor** | `get_network_requests` (captures all XHR/fetch/assets via DevTools API) |
| **Console Logs** | `get_console_logs` · `execute_javascript` |
| **Performance** | `get_performance_metrics` · `get_memory_info` · `get_resource_timings` |
| **Storage** | `get_local_storage` · `get_session_storage` |
| **Cookies** | `get_cookies` |

---

## Architecture

```
DevTools Panel (panel.js)          Background SW (service-worker.js)
├── UI: chat + tool toggles   ←──  ├── Claude / Gemini streaming API
├── Network log capture            ├── Tool-call loop coordinator
├── Tool execution engine          └── MCP client
│   ├── chrome.scripting
│   ├── chrome.cookies
│   └── chrome.devtools.network
└── Port ←────────────────────────→ Port
```

**Message flow:**
1. User sends message → panel opens Port to background
2. Background calls AI API (streaming chunks back via Port)
3. AI emits tool call → background forwards to panel
4. Panel executes tool (DOM/network/storage/etc.)
5. Panel sends result back → background forwards to AI
6. Loop until AI stops calling tools → `done`

---

## File Structure

```
ai-debug-assistant/
├── manifest.json
├── background/
│   └── service-worker.js     # AI API calls, MCP client, tool loop
├── devtools/
│   ├── devtools.html         # Registers DevTools panel
│   └── devtools.js
├── panel/
│   ├── panel.html            # Main UI
│   ├── panel.css
│   └── panel.js              # Tool execution, chat, UI logic
├── content/
│   └── content.js            # Page-context bridge (performance, storage)
├── lib/
│   ├── ai-client.js          # Claude + Gemini + window.ai abstraction
│   ├── mcp-client.js         # JSON-RPC 2.0 MCP HTTP client
│   ├── tools-registry.js     # Tool definitions (Claude + Gemini format)
│   ├── markdown.js           # Markdown renderer + syntax highlighter
│   └── storage.js            # chrome.storage.local helpers
├── popup/
│   └── popup.{html,css,js}   # Toolbar popup
├── settings/
│   └── settings.{html,css,js} # Options page
├── icons/                    # Generated by generate-icons.py
└── scripts/
    └── generate-icons.py     # PNG icon generator (stdlib only)
```

---

## Development

No build step required — pure ES modules loaded natively.

**Reload after changes:**
- Background / manifest changes: `chrome://extensions` → refresh button
- Panel / lib changes: close and reopen DevTools

**Debugging:**
- Panel JS errors: DevTools → Console (while panel is open)
- Background SW errors: `chrome://extensions` → "Service Worker" → Inspect

---

## Security Notes

- API keys stored in `chrome.storage.local` (local to your Chrome profile, not synced)
- Keys never sent anywhere except the respective AI provider's API endpoint
- `execute_javascript` tool runs arbitrary JS in the page — only use on pages you trust
- MCP connections go to `localhost` by default; configure HTTPS + auth token for remote servers

---

## License

MIT
