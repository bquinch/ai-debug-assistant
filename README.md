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

### 1. Build & load extension

```bash
cd ai-debug-assistant
npm install
python3 scripts/generate-icons.py   # generate icons (once)
npm run build                        # build into dist/
```

Then in Chrome:
1. Open `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** → select the **`dist/`** folder (the build output)

> While developing, run `npm run dev` to rebuild `dist/` on every change, then hit the ↻ refresh icon on the extension card in `chrome://extensions`.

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
DevTools/Side Panel (Panel.tsx)    Background SW (service-worker.ts)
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

Built with **React 18 + TypeScript + Vite** (`vite-plugin-web-extension`). All source lives in `src/`; Vite reads entry points from `manifest.json` and emits the loadable extension into `dist/`.

```
ai-debug-assistant/
├── manifest.json
├── vite.config.ts
├── src/
│   ├── background/service-worker.ts  # AI API calls, MCP client, tool loop
│   ├── content/content.ts            # Page-context bridge (performance, storage)
│   ├── devtools/                     # Registers the DevTools panel
│   ├── panel/Panel.tsx               # Main UI: tool execution, chat, MCP + WebMCP
│   ├── popup/Popup.tsx               # Toolbar popup
│   ├── settings/Settings.tsx         # Options page
│   └── lib/
│       ├── ai-client.ts              # Claude + Gemini + window.ai abstraction
│       ├── mcp-client.ts             # JSON-RPC 2.0 MCP HTTP client
│       ├── webmcp.ts                 # navigator.modelContext (WebMCP) integration
│       ├── tools-registry.ts         # Tool definitions (Claude + Gemini format)
│       ├── markdown.ts               # Markdown renderer + syntax highlighter
│       ├── storage.ts                # chrome.storage.local helpers
│       └── types.ts
├── icons/                            # Generated by generate-icons.py
├── scripts/generate-icons.py         # PNG icon generator (stdlib only)
└── dist/                             # Build output — load this in Chrome
```

---

## Development

```bash
npm run dev        # vite build --watch — rebuilds dist/ on change
npm run build      # one-off production build
npm run lint:fix   # ESLint autofix
npm run typecheck  # tsc --noEmit
```

**Reload after changes** (Chrome doesn't auto-reload extensions):
- Background / manifest changes: `chrome://extensions` → refresh button
- Panel / lib changes: close and reopen DevTools

**Debugging:**
- Panel errors: DevTools → Console (while panel is open)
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
