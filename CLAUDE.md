# AI Debug Assistant

Chrome Manifest V3 extension — an AI-powered DevTools/Side-Panel assistant. Chat with Claude, Gemini, `window.ai` (Gemini Nano), or a local MCP server to inspect and debug any web page using real browser data (DOM, network, console, performance, storage, cookies).

Stack: **React 18 + TypeScript + Vite**, bundled with `vite-plugin-web-extension`. Single package (not a monorepo).

## Key commands

| Command | Purpose |
|---------|---------|
| `npm run dev` | `vite build --watch` — rebuild into `dist/` on change |
| `npm run build` | One-off production build into `dist/` |
| `npm run lint` / `npm run lint:fix` | ESLint (`src` only) |
| `npm run typecheck` | `tsc --noEmit` |

**Load the extension:** `chrome://extensions` → enable Developer mode → **Load unpacked** → select the `dist/` folder (the build output, not the repo root).

**Reload after changes:** background/manifest → refresh the extension in `chrome://extensions`; panel/lib → close and reopen DevTools.

## Architecture

`src/` is the source of truth; Vite reads entry points from `manifest.json` and emits `dist/`.

- `src/background/service-worker.ts` — AI API calls + streaming, tool-call loop coordination, MCP client, message routing.
- `src/content/content.ts` — page-context bridge (storage, performance, etc.).
- `src/devtools/` — registers the **AI Debug** DevTools panel.
- `src/panel/Panel.tsx` — main chat UI, tool toggles, tool execution, MCP + WebMCP status. Used by both the DevTools panel and the Side Panel.
- `src/popup/Popup.tsx` — toolbar popup (status + launchers).
- `src/settings/Settings.tsx` — options page (provider / API keys / model selection).
- `src/lib/`:
  - `ai-client.ts` — Claude / Gemini / `window.ai` / MCP provider abstraction.
  - `mcp-client.ts` — JSON-RPC 2.0 MCP client over HTTP.
  - `webmcp.ts` — `navigator.modelContext` (WebMCP): detect, discover page tools, register debug tools, page-tool bridge.
  - `tools-registry.ts` — `TOOL_GROUPS` definitions (Claude + Gemini formats).
  - `markdown.ts`, `storage.ts` (`chrome.storage.local` helpers), `types.ts`.

**Tool message flow:** panel ↔ background over a `Port`. User message → background streams AI response → AI emits tool call → background forwards to panel → panel executes the tool (DOM/network/storage/MCP/WebMCP) → result back to AI → loop until done.

> Note: the top-level `background/`, `content/`, `lib/`, `panel/`, `popup/`, `settings/`, `devtools/` `.js` files are the **legacy pre-Vite version**. They are not built or loaded — edit `src/` only.

## Coding rules

### General
- Code and comments in English
- Add comments only when they clarify non-obvious behavior; do not remove existing comments unless incorrect or the code they describe was removed

### TypeScript
- No `export default` — use named exports
- Always use arrow functions
- Strict typing — avoid `any`; prefer narrowing, generics, or `satisfies` over `as` (`as const` is fine)
- Prefer pure data transforms (`map`/`filter`/`reduce`/`flatMap`) over mutating state; use loops only when clearer

### React
- Functional components with TypeScript

### Chrome extension specifics
- Code that must see the page's real `window`/`navigator` (e.g. `navigator.modelContext`) runs via `chrome.scripting.executeScript` with `world: 'MAIN'`; the bridge back to the extension uses `world: 'ISOLATED'`. See `src/lib/webmcp.ts`.
- Permissions and entry points are declared in `manifest.json`.
