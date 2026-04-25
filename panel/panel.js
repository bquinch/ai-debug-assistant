/**
 * DevTools Panel — main controller.
 *
 * Architecture:
 * - This panel runs in the DevTools context (has chrome.devtools.* APIs)
 * - It opens a Port to the background service worker to stream AI responses
 * - Tool execution happens HERE (panel can call scripting, devtools network, etc.)
 * - Background only handles AI API calls and MCP coordination
 */

import { renderMarkdown } from '../lib/markdown.js';
import { getSettings, saveSettings } from '../lib/storage.js';
import { TOOL_GROUPS, buildClaudeTools, buildGeminiTools } from '../lib/tools-registry.js';
import { MCPClient } from '../lib/mcp-client.js';
import {
  detectWebMCP,
  getPageTools,
  registerDebugTools,
  setupToolCallBridge,
  chatViaModelContext,
  callPageTool,
} from '../lib/webmcp.js';

// ── State ─────────────────────────────────────────────────────────────────────

const state = {
  tabId: chrome.devtools.inspectedWindow.tabId,
  networkLog: [],
  consoleLogs: [],
  messages: [],        // full conversation history (for AI)
  settings: null,
  mcpTools: [],
  webmcp: {
    available: false,   // navigator.modelContext detected in page
    pageTools: [],      // tools registered by the page via navigator.modelContext
    registered: false,  // have we pushed our debug tools into navigator.modelContext?
    hasModel: false,    // does navigator.modelContext expose a prompt/createSession API?
  },
  enabledGroups: {},
  isLoading: false,
  port: null,
  currentAssistantEl: null,
  currentAssistantText: '',
};

// ── Initialisation ─────────────────────────────────────────────────────────────

async function init() {
  state.settings = await getSettings();
  state.enabledGroups = { ...state.settings.tools };

  renderToolToggles();
  updateHeader();
  setupNetworkCapture();
  setupConsoleCapture();
  bindEvents();
  loadTabUrl();
  await Promise.all([
    refreshMCPStatus(),
    refreshWebMCPStatus(),
  ]);
}

function loadTabUrl() {
  chrome.tabs.get(state.tabId, (tab) => {
    const el = document.getElementById('tab-url');
    if (el && tab?.url) el.textContent = new URL(tab.url).hostname;
  });
}

// ── Header ─────────────────────────────────────────────────────────────────────

function updateHeader() {
  const { provider, claudeModel, geminiModel } = state.settings;
  const badge = document.getElementById('provider-badge');
  if (provider === 'claude') badge.textContent = `Claude · ${claudeModel}`;
  else if (provider === 'gemini') badge.textContent = `Gemini · ${geminiModel}`;
  else if (provider === 'mcp') badge.textContent = 'MCP server';
  else if (provider === 'window-ai') badge.textContent = 'window.ai';
  else badge.textContent = 'Not configured';
}

// ── Network capture (DevTools API) ─────────────────────────────────────────────

function setupNetworkCapture() {
  chrome.devtools.network.onRequestFinished.addListener((req) => {
    state.networkLog.push({
      url: req.request.url,
      method: req.request.method,
      status: req.response.status,
      statusText: req.response.statusText,
      type: req.type || 'other',
      duration: req.time?.toFixed(1),
      size: req.response.bodySize,
      requestHeaders: req.request.headers?.slice(0, 10),
      responseHeaders: req.response.headers?.slice(0, 10),
    });
    if (state.networkLog.length > 200) state.networkLog.shift();
  });
}

// ── Console capture ─────────────────────────────────────────────────────────────
// We intercept console via executeScript to capture from page context.
// Also capture DevTools console warnings/errors if accessible.

function setupConsoleCapture() {
  // Inject a small console interceptor into the page
  chrome.scripting.executeScript({
    target: { tabId: state.tabId },
    world: 'MAIN',
    func: () => {
      if (window.__aiDebugConsoleSetup) return;
      window.__aiDebugConsoleSetup = true;
      window.__aiDebugLogs = [];
      const methods = ['log', 'warn', 'error', 'info', 'debug'];
      methods.forEach(m => {
        const orig = console[m].bind(console);
        console[m] = (...args) => {
          window.__aiDebugLogs.push({
            level: m,
            message: args.map(a => {
              try { return typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a); }
              catch { return String(a); }
            }).join(' '),
            timestamp: Date.now(),
          });
          if (window.__aiDebugLogs.length > 500) window.__aiDebugLogs.shift();
          orig(...args);
        };
      });
    },
  }).catch(() => {/* ignore — may fail on restricted pages */});
}

// ── Tool toggles ───────────────────────────────────────────────────────────────

function renderToolToggles() {
  const container = document.getElementById('tool-toggles');
  container.innerHTML = '';

  for (const [key, group] of Object.entries(TOOL_GROUPS)) {
    const enabled = state.enabledGroups[key] ?? false;

    const div = document.createElement('div');
    div.className = 'tool-group';
    div.innerHTML = `
      <label class="tool-toggle">
        <span class="icon">${group.icon}</span>
        <span class="label">${group.label}</span>
        <label class="toggle-switch">
          <input type="checkbox" data-group="${key}" ${enabled ? 'checked' : ''}>
          <span class="slider"></span>
        </label>
      </label>
      <div class="tool-desc">${group.description}</div>
    `;
    container.appendChild(div);
  }

  container.querySelectorAll('input[type=checkbox]').forEach(cb => {
    cb.addEventListener('change', async (e) => {
      const g = e.target.dataset.group;
      state.enabledGroups[g] = e.target.checked;
      await saveSettings({ tools: { ...state.enabledGroups } });
    });
  });
}

// ── MCP status ─────────────────────────────────────────────────────────────────

async function refreshMCPStatus() {
  const el = document.getElementById('mcp-status');
  if (!state.settings.mcpUrl) {
    el.textContent = 'No URL configured';
    el.className = '';
    return;
  }

  el.textContent = 'Connecting…';
  el.className = '';

  const res = await chrome.runtime.sendMessage({
    type: 'fetch_mcp_tools',
    settings: state.settings,
  });

  if (res.ok) {
    state.mcpTools = res.tools;
    el.textContent = `✓ ${res.tools.length} tool${res.tools.length !== 1 ? 's' : ''} from MCP`;
    el.className = 'ok';
  } else {
    state.mcpTools = [];
    el.textContent = res.error || 'Connection failed';
    el.className = 'error';
  }
}

// ── WebMCP / navigator.modelContext status ─────────────────────────────────────

async function refreshWebMCPStatus() {
  const el = document.getElementById('webmcp-status');
  if (!el) return;

  el.textContent = 'Detecting…';
  el.className = 'webmcp-status';

  const info = await detectWebMCP(state.tabId);
  state.webmcp.available = info.available;
  state.webmcp.hasModel = info.hasPrompt;

  if (!info.available) {
    el.textContent = 'navigator.modelContext not detected';
    el.className = 'webmcp-status unavailable';
    return;
  }

  // Read tools the page has registered
  state.webmcp.pageTools = await getPageTools(state.tabId);

  // Push our debug tools into navigator.modelContext
  const toolDefs = buildEnabledToolDefs();
  state.webmcp.registered = await registerDebugTools(state.tabId, toolDefs);
  await setupToolCallBridge(state.tabId);

  const parts = [`✓ Available`];
  if (info.hasPrompt) parts.push('model API');
  if (state.webmcp.pageTools.length) parts.push(`${state.webmcp.pageTools.length} page tools`);
  if (state.webmcp.registered) parts.push(`${toolDefs.length} debug tools registered`);

  el.textContent = parts.join(' · ');
  el.className = 'webmcp-status ok';

  renderWebMCPPageTools();
}

function buildEnabledToolDefs() {
  // Flat list of tool definitions for all enabled groups, in Claude format
  return buildClaudeTools(state.enabledGroups);
}

function renderWebMCPPageTools() {
  const container = document.getElementById('webmcp-page-tools');
  if (!container) return;
  if (!state.webmcp.pageTools.length) {
    container.innerHTML = '';
    return;
  }
  container.innerHTML = `
    <div class="tool-section-label">Page tools (navigator.modelContext)</div>
    ${state.webmcp.pageTools.map(t => `
      <div class="page-tool-item" title="${escapeHtml(t.description)}">
        <span class="page-tool-icon">🔌</span>
        <span class="page-tool-name">${escapeHtml(t.name)}</span>
      </div>
    `).join('')}
  `;
}

// ── Event bindings ─────────────────────────────────────────────────────────────

function bindEvents() {
  const input = document.getElementById('user-input');
  const sendBtn = document.getElementById('btn-send');
  const clearBtn = document.getElementById('btn-clear');

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  });

  sendBtn.addEventListener('click', sendMessage);
  clearBtn.addEventListener('click', clearConversation);

  document.getElementById('btn-validate').addEventListener('click', validateConnection);
  document.getElementById('btn-settings').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'open_settings' });
  });
  document.getElementById('btn-dismiss-error').addEventListener('click', () => {
    document.getElementById('error-banner').classList.remove('show');
  });
  document.getElementById('btn-refresh-mcp').addEventListener('click', refreshMCPStatus);
  document.getElementById('btn-refresh-webmcp')?.addEventListener('click', refreshWebMCPStatus);

  // Copy buttons (delegated)
  document.getElementById('messages').addEventListener('click', (e) => {
    if (e.target.classList.contains('copy-btn')) {
      const code = decodeURIComponent(e.target.dataset.code || '');
      navigator.clipboard.writeText(code).then(() => {
        e.target.textContent = 'Copied!';
        setTimeout(() => (e.target.textContent = 'Copy'), 1500);
      });
    }
    if (e.target.classList.contains('tool-call-header')) {
      const body = e.target.nextElementSibling;
      if (body) body.classList.toggle('collapsed');
    }
  });

  // Reload settings when they change (settings page saved)
  chrome.storage.onChanged.addListener(async () => {
    state.settings = await getSettings();
    state.enabledGroups = { ...state.settings.tools };
    renderToolToggles();
    updateHeader();
  });
}

// ── Connection validation ──────────────────────────────────────────────────────

async function validateConnection() {
  const dot = document.getElementById('status-dot');
  dot.className = 'status-dot';
  showToast('Testing connection…');

  const res = await chrome.runtime.sendMessage({
    type: 'validate_connection',
    settings: state.settings,
  });

  if (res.ok) {
    dot.className = 'status-dot ok';
    showToast('Connection OK ✓', 'success');
  } else {
    dot.className = 'status-dot error';
    showToast(`Error: ${res.error}`, 'error');
  }
}

// ── Chat ───────────────────────────────────────────────────────────────────────

async function sendMessage() {
  const input = document.getElementById('user-input');
  const text = input.value.trim();
  if (!text || state.isLoading) return;

  input.value = '';
  input.style.height = 'auto';

  // Hide welcome screen on first message
  const welcome = document.getElementById('welcome');
  if (welcome) welcome.remove();

  // Append user message to UI and history
  appendMessage('user', text);
  state.messages.push({ role: 'user', content: text });

  // Disable input
  setLoading(true);

  // navigator.modelContext provider: bypass background SW entirely
  if (state.settings.provider === 'navigator-modelcontext') {
    await sendViaModelContext(text);
    return;
  }

  // Open port and send to background
  state.port = chrome.runtime.connect({ name: 'ai-chat' });
  state.port.onMessage.addListener(handlePortMessage);
  state.port.onDisconnect.addListener(() => {
    setLoading(false);
    if (state.currentAssistantEl) finalizeAssistant();
  });

  // Start a new assistant bubble
  state.currentAssistantEl = createAssistantBubble();
  state.currentAssistantText = '';

  // Merge page tools from navigator.modelContext into MCP tools list
  const allExtraTools = [
    ...state.mcpTools,
    ...state.webmcp.pageTools,
  ];

  state.port.postMessage({
    type: 'chat_request',
    settings: state.settings,
    conversationMessages: state.messages,
    enabledGroups: state.enabledGroups,
    mcpTools: allExtraTools,
  });
}

/**
 * Chat via navigator.modelContext directly (no background SW needed).
 * Used when provider = 'navigator-modelcontext'.
 */
async function sendViaModelContext(userText) {
  if (!state.webmcp.available) {
    showError('navigator.modelContext not available on this page.');
    setLoading(false);
    return;
  }

  state.currentAssistantEl = createAssistantBubble();
  state.currentAssistantText = '';

  try {
    await chatViaModelContext(
      state.tabId,
      userText,
      state.settings.systemPrompt,
      (chunk) => { if (chunk.type === 'text') appendChunk(chunk.text); }
    );
    finalizeAssistant();
  } catch (e) {
    showError(e.message);
    finalizeAssistant();
  }
  setLoading(false);
}

function handlePortMessage(msg) {
  switch (msg.type) {
    case 'chunk':
      appendChunk(msg.text);
      break;

    case 'tool_call':
      handleToolCall(msg.toolCall);
      break;

    case 'tool_loop_continue':
      // After tool results are sent back, a new assistant chunk stream starts
      // Close the current bubble and open a new one
      finalizeAssistant();
      state.currentAssistantEl = createAssistantBubble();
      state.currentAssistantText = '';
      break;

    case 'done':
      finalizeAssistant();
      if (msg.finalMessages) state.messages = msg.finalMessages;
      setLoading(false);
      break;

    case 'error':
      finalizeAssistant();
      showError(msg.message);
      setLoading(false);
      break;
  }
}

function appendChunk(text) {
  if (!state.currentAssistantEl) return;
  state.currentAssistantText += text;
  const bubble = state.currentAssistantEl.querySelector('.bubble');
  if (bubble) bubble.innerHTML = renderMarkdown(state.currentAssistantText) + typingIndicator();
  scrollToBottom();
}

function finalizeAssistant() {
  if (!state.currentAssistantEl) return;
  const bubble = state.currentAssistantEl.querySelector('.bubble');
  if (bubble) bubble.innerHTML = renderMarkdown(state.currentAssistantText);

  if (state.currentAssistantText) {
    state.messages.push({ role: 'assistant', content: state.currentAssistantText });
  }

  state.currentAssistantEl = null;
  state.currentAssistantText = '';
  scrollToBottom();
}

function typingIndicator() {
  return '<span class="typing-dots"> <span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span></span>';
}

// ── Tool execution ─────────────────────────────────────────────────────────────

async function handleToolCall(toolCall) {
  const { id, name, args } = toolCall;

  // Show tool call in UI (with collapsible args)
  const block = createToolCallBlock(name, args);
  const messages = document.getElementById('messages');
  messages.appendChild(block);
  scrollToBottom();

  let result;
  try {
    result = await executeTool(name, args);
    setToolResult(block, result, 'success');
  } catch (e) {
    result = { error: e.message };
    setToolResult(block, result, 'error');
  }

  // Send result back to background service worker
  state.port.postMessage({ type: 'tool_result', id, name, result });
}

async function executeTool(name, args) {
  switch (name) {
    // ── Network (uses captured DevTools log) ──
    case 'get_network_requests': {
      let log = state.networkLog;
      if (args?.filter) log = log.filter(r => r.url.includes(args.filter));
      if (args?.type) log = log.filter(r => r.type === args.type);
      return { requests: log.slice(-(args?.limit || 20)) };
    }

    // ── Console ──
    case 'get_console_logs': {
      const logs = await execInPage(() => window.__aiDebugLogs || []);
      let filtered = logs || [];
      if (args?.level && args.level !== 'all') {
        filtered = filtered.filter(l => l.level === args.level);
      }
      return { logs: filtered.slice(-(args?.limit || 50)) };
    }

    // ── DOM ──
    case 'get_page_html': {
      if (args?.selector) {
        return execInPage((sel) => {
          const el = document.querySelector(sel);
          return el ? el.outerHTML : `No element found for selector: ${sel}`;
        }, [args.selector]);
      }
      return execInPage(() => document.documentElement.outerHTML.substring(0, 50000));
    }

    case 'inspect_element': {
      return execInPage((sel) => {
        const el = document.querySelector(sel);
        if (!el) return { error: `No element found: ${sel}` };
        const rect = el.getBoundingClientRect();
        return {
          tagName: el.tagName,
          id: el.id,
          className: el.className,
          textContent: el.textContent.trim().substring(0, 500),
          outerHTML: el.outerHTML.substring(0, 3000),
          attributes: Object.fromEntries(Array.from(el.attributes).map(a => [a.name, a.value])),
          boundingBox: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          childCount: el.childElementCount,
          isVisible: rect.width > 0 && rect.height > 0,
        };
      }, [args.selector]);
    }

    case 'find_elements': {
      return execInPage((sel, limit) => {
        const els = Array.from(document.querySelectorAll(sel)).slice(0, limit);
        return {
          count: document.querySelectorAll(sel).length,
          elements: els.map(el => ({
            tagName: el.tagName,
            id: el.id,
            className: el.className.substring(0, 100),
            textContent: el.textContent.trim().substring(0, 100),
          })),
        };
      }, [args.selector, args.limit || 10]);
    }

    case 'get_computed_styles': {
      return execInPage((sel, props) => {
        const el = document.querySelector(sel);
        if (!el) return { error: `No element found: ${sel}` };
        const styles = getComputedStyle(el);
        if (props?.length) {
          return Object.fromEntries(props.map(p => [p, styles.getPropertyValue(p)]));
        }
        // Return a curated set of common properties
        const common = ['color','background-color','font-size','font-family','font-weight',
          'margin','padding','width','height','display','position','flex','grid',
          'border','border-radius','opacity','z-index','overflow','cursor'];
        return Object.fromEntries(common.map(p => [p, styles.getPropertyValue(p)]));
      }, [args.selector, args.properties]);
    }

    case 'get_accessibility_tree': {
      return execInPage((sel) => {
        const root = sel ? document.querySelector(sel) : document.body;
        if (!root) return { error: 'Root element not found' };
        const getTree = (el, depth) => {
          if (depth > 5) return null;
          const role = el.getAttribute('role') || el.tagName.toLowerCase();
          const label = el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.textContent.trim().substring(0, 50);
          return {
            role, label,
            children: Array.from(el.children).slice(0, 10).map(c => getTree(c, depth + 1)).filter(Boolean),
          };
        };
        return getTree(root, 0);
      }, [args?.selector || null]);
    }

    // ── JS execution ──
    case 'execute_javascript': {
      return execInPage((code) => {
        try {
          const result = eval(code); // eslint-disable-line no-eval
          return { result: typeof result === 'object' ? JSON.stringify(result, null, 2) : String(result) };
        } catch (e) {
          return { error: e.message };
        }
      }, [args.code]);
    }

    // ── Performance ──
    case 'get_performance_metrics': {
      return execInPage(() => {
        const nav = performance.getEntriesByType('navigation')[0] || {};
        const paint = Object.fromEntries(performance.getEntriesByType('paint').map(e => [e.name, Math.round(e.startTime)]));
        const lcp = performance.getEntriesByType('largest-contentful-paint').pop();
        return {
          navigationTiming: {
            domContentLoaded: Math.round(nav.domContentLoadedEventEnd - nav.startTime),
            load: Math.round(nav.loadEventEnd - nav.startTime),
            ttfb: Math.round(nav.responseStart - nav.requestStart),
            dnsLookup: Math.round(nav.domainLookupEnd - nav.domainLookupStart),
            tcpConnect: Math.round(nav.connectEnd - nav.connectStart),
          },
          paint,
          lcp: lcp ? Math.round(lcp.startTime) : null,
          url: location.href,
        };
      });
    }

    case 'get_memory_info': {
      return execInPage(() => {
        const m = performance.memory;
        if (!m) return { error: 'performance.memory not available' };
        return {
          usedJSHeapMB: (m.usedJSHeapSize / 1e6).toFixed(2),
          totalJSHeapMB: (m.totalJSHeapSize / 1e6).toFixed(2),
          limitMB: (m.jsHeapSizeLimit / 1e6).toFixed(2),
        };
      });
    }

    case 'get_resource_timings': {
      return execInPage((limit) => {
        return performance.getEntriesByType('resource').slice(-limit).map(e => ({
          name: e.name.split('?')[0],
          type: e.initiatorType,
          durationMs: Math.round(e.duration),
          sizeBytes: e.transferSize,
          cached: e.transferSize === 0 && e.decodedBodySize > 0,
        }));
      }, [args?.limit || 20]);
    }

    // ── Storage ──
    case 'get_local_storage': {
      return execInPage((key) => {
        if (key) return { [key]: localStorage.getItem(key) };
        const items = {};
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          items[k] = localStorage.getItem(k);
        }
        return items;
      }, [args?.key]);
    }

    case 'get_session_storage': {
      return execInPage((key) => {
        if (key) return { [key]: sessionStorage.getItem(key) };
        const items = {};
        for (let i = 0; i < sessionStorage.length; i++) {
          const k = sessionStorage.key(i);
          items[k] = sessionStorage.getItem(k);
        }
        return items;
      }, [args?.key]);
    }

    // ── Cookies ──
    case 'get_cookies': {
      const tab = await chrome.tabs.get(state.tabId);
      const url = tab.url;
      const cookies = await chrome.cookies.getAll({ url });
      if (args?.name) return cookies.filter(c => c.name === args.name);
      return cookies.map(c => ({ name: c.name, value: c.value, domain: c.domain, secure: c.secure, httpOnly: c.httpOnly }));
    }

    default: {
      // Try MCP server tools
      if (state.mcpTools.some(t => t.name === name)) {
        return callMCPTool(name, args);
      }
      // Try navigator.modelContext page tools
      if (state.webmcp.pageTools.some(t => t.name === name)) {
        return callPageTool(state.tabId, name, args);
      }
      throw new Error(`Unknown tool: ${name}`);
    }
  }
}

async function execInPage(fn, args = []) {
  const results = await chrome.scripting.executeScript({
    target: { tabId: state.tabId },
    world: 'MAIN',
    func: fn,
    args,
  });
  return results[0]?.result;
}

async function callMCPTool(name, args) {
  const client = new MCPClient(state.settings.mcpUrl, state.settings.mcpAuthToken);
  await client.initialize();
  return client.callTool(name, args);
}

// ── UI helpers ─────────────────────────────────────────────────────────────────

function appendMessage(role, text) {
  const welcome = document.getElementById('welcome');
  if (welcome) welcome.remove();

  const div = document.createElement('div');
  div.className = `message ${role}`;

  const label = role === 'user' ? 'You' : 'Assistant';
  div.innerHTML = `
    <div class="role-label">${label}</div>
    <div class="bubble">${role === 'user' ? escapeHtml(text) : renderMarkdown(text)}</div>
  `;

  document.getElementById('messages').appendChild(div);
  scrollToBottom();
  return div;
}

function createAssistantBubble() {
  const div = document.createElement('div');
  div.className = 'message assistant';
  div.innerHTML = `
    <div class="role-label">Assistant</div>
    <div class="bubble">${typingIndicator()}</div>
  `;
  document.getElementById('messages').appendChild(div);
  scrollToBottom();
  return div;
}

function createToolCallBlock(name, args) {
  const div = document.createElement('div');
  div.className = 'tool-call-block';
  div.innerHTML = `
    <div class="tool-call-header">
      <span>🔧</span>
      <span class="tool-name">${name}</span>
      <span class="tool-status">Running…</span>
    </div>
    <div class="tool-call-body">
      ${escapeHtml(JSON.stringify(args, null, 2))}
    </div>
  `;
  return div;
}

function setToolResult(block, result, status) {
  const statusEl = block.querySelector('.tool-status');
  if (statusEl) statusEl.textContent = status === 'success' ? '✓ Done' : '✗ Error';

  const resultStr = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
  const resultDiv = document.createElement('div');
  resultDiv.className = 'tool-result-body';
  resultDiv.textContent = resultStr.substring(0, 3000);
  if (resultStr.length > 3000) resultDiv.textContent += '\n… (truncated)';
  block.appendChild(resultDiv);
  scrollToBottom();
}

function setLoading(loading) {
  state.isLoading = loading;
  document.getElementById('btn-send').disabled = loading;
  document.getElementById('user-input').disabled = loading;
}

function clearConversation() {
  state.messages = [];
  const messages = document.getElementById('messages');
  messages.innerHTML = `
    <div id="welcome">
      <div class="big-icon">🤖</div>
      <h3>AI Debug Assistant</h3>
      <p>Enable tools in the sidebar, then ask anything about the current page.</p>
    </div>
  `;
  if (state.port) {
    try { state.port.disconnect(); } catch {}
    state.port = null;
  }
  setLoading(false);
}

function scrollToBottom() {
  const el = document.getElementById('messages');
  el.scrollTop = el.scrollHeight;
}

function showError(message) {
  const banner = document.getElementById('error-banner');
  document.getElementById('error-text').textContent = message;
  banner.classList.add('show');
}

function showToast(message, type = '') {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.className = `show ${type}`;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { toast.className = ''; }, 3000);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Boot ──────────────────────────────────────────────────────────────────────

init();
