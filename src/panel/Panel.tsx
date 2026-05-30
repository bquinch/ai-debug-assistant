import { useState, useEffect, useRef, useCallback } from 'react';
import { getSettings, saveSettings, getCustomTools, saveCustomTools } from '../lib/storage';
import { TOOL_GROUPS, buildClaudeTools } from '../lib/tools-registry';
import { MCPClient } from '../lib/mcp-client';
import {
  detectWebMCP,
  getPageTools,
  registerDebugTools,
  setupToolCallBridge,
  chatViaModelContext,
  callPageTool,
} from '../lib/webmcp';
import { renderMarkdown } from '../lib/markdown';
import type { Settings, Message, MCPTool, NetworkEntry, ToolCall, WebMCPState, CustomTool } from '../lib/types';

// ── Display entry types ───────────────────────────────────────────────────────

type UserEntry = { id: string; kind: 'user'; text: string };
type AssistantEntry = { id: string; kind: 'assistant'; text: string; thoughtText: string; draft: boolean };
type ToolCallEntry = {
  id: string;
  kind: 'tool-call';
  toolId: string;
  name: string;
  args: Record<string, unknown>;
  status: 'running' | 'success' | 'error';
  result?: unknown;
};
type DisplayEntry = UserEntry | AssistantEntry | ToolCallEntry;

// ── create_tool meta-tool definition ─────────────────────────────────────────

const CREATE_TOOL_DEF: MCPTool = {
  name: 'create_tool',
  description:
    'Create a new custom debug tool that executes JavaScript in the inspected page. ' +
    'The tool is saved permanently and available immediately in future messages. ' +
    'Write `code` as the body of a function: it receives an `args` object matching your parameter schema and must return a value.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Tool name in snake_case, e.g. check_images_alt_text.' },
      description: { type: 'string', description: 'What the tool does and what it returns.' },
      parameters: {
        type: 'string',
        description:
          'JSON-encoded object describing the tool parameters as a JSON Schema "properties" map. ' +
          'Example: {"selector":{"type":"string","description":"CSS selector"}}. Use "{}" for no parameters.',
      },
      code: {
        type: 'string',
        description:
          'JavaScript function body. Has access to `document`, `window`, and `args`. Must return a value. ' +
          'Example: "return Array.from(document.querySelectorAll(args.selector)).map(el => el.textContent.trim());"',
      },
    },
    required: ['name', 'description', 'code'],
  },
  source: 'built-in',
};

// ── Tool execution ────────────────────────────────────────────────────────────

const execInPage = async <T,>(
  tabId: number,
  fn: (...args: unknown[]) => T,
  args: unknown[] = [],
): Promise<T> => {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: fn,
    args,
  });
  return results[0]?.result as T;
};

const executeTool = async (
  name: string,
  args: Record<string, unknown>,
  tabId: number,
  networkLog: NetworkEntry[],
  mcpTools: MCPTool[],
  pageTools: MCPTool[],
  settings: Settings,
  customTools: CustomTool[],
  onCustomToolsChange: (tools: CustomTool[]) => void,
): Promise<unknown> => {
  switch (name) {
    case 'get_network_requests': {
      let log = [...networkLog];
      if (args?.filter) log = log.filter((r) => r.url.includes(args.filter as string));
      if (args?.type) log = log.filter((r) => r.type === args.type);
      return { requests: log.slice(-(Number(args?.limit) || 20)) };
    }

    case 'get_console_logs': {
      type LogEntry = { level: string; message: string; timestamp: number };
      const logs = await execInPage<LogEntry[]>(
        tabId,
        () => (window as unknown as { __aiDebugLogs?: LogEntry[] }).__aiDebugLogs || [],
      );
      let filtered = logs || [];
      if (args?.level && args.level !== 'all') {
        filtered = filtered.filter((l) => l.level === args.level);
      }
      return { logs: filtered.slice(-(Number(args?.limit) || 50)) };
    }

    case 'get_page_html':
      if (args?.selector) {
        return execInPage(tabId, (sel: unknown) => {
          const el = document.querySelector(sel as string);
          return el ? el.outerHTML : `No element found for selector: ${sel}`;
        }, [args.selector]);
      }
      return execInPage(tabId, () => document.documentElement.outerHTML.substring(0, 50000));

    case 'inspect_element':
      return execInPage(tabId, (sel: unknown) => {
        const el = document.querySelector(sel as string);
        if (!el) return { error: `No element found: ${sel}` };
        const rect = el.getBoundingClientRect();
        return {
          tagName: el.tagName,
          id: el.id,
          className: el.className,
          textContent: el.textContent?.trim().substring(0, 500),
          outerHTML: el.outerHTML.substring(0, 3000),
          attributes: Object.fromEntries(Array.from(el.attributes).map((a) => [a.name, a.value])),
          boundingBox: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          childCount: el.childElementCount,
          isVisible: rect.width > 0 && rect.height > 0,
        };
      }, [args.selector]);

    case 'find_elements':
      return execInPage(tabId, (sel: unknown, limit: unknown) => {
        const els = Array.from(document.querySelectorAll(sel as string)).slice(0, limit as number);
        return {
          count: document.querySelectorAll(sel as string).length,
          elements: els.map((el) => ({
            tagName: el.tagName,
            id: el.id,
            className: el.className.substring(0, 100),
            textContent: el.textContent?.trim().substring(0, 100),
          })),
        };
      }, [args.selector, args.limit || 10]);

    case 'get_computed_styles':
      return execInPage(tabId, (sel: unknown, props: unknown) => {
        const el = document.querySelector(sel as string);
        if (!el) return { error: `No element found: ${sel}` };
        const styles = getComputedStyle(el);
        if (Array.isArray(props) && props.length) {
          return Object.fromEntries((props as string[]).map((p) => [p, styles.getPropertyValue(p)]));
        }
        const common = ['color','background-color','font-size','font-family','font-weight',
          'margin','padding','width','height','display','position','flex','grid',
          'border','border-radius','opacity','z-index','overflow','cursor'];
        return Object.fromEntries(common.map((p) => [p, styles.getPropertyValue(p)]));
      }, [args.selector, args.properties]);

    case 'get_accessibility_tree':
      return execInPage(tabId, (sel: unknown) => {
        const root = sel ? document.querySelector(sel as string) : document.body;
        if (!root) return { error: 'Root element not found' };
        type TreeNode = { role: string; label: string; children: TreeNode[] };
        const getTree = (el: Element, depth: number): TreeNode | null => {
          if (depth > 5) return null;
          const role = el.getAttribute('role') || el.tagName.toLowerCase();
          const label =
            el.getAttribute('aria-label') ||
            el.getAttribute('aria-labelledby') ||
            el.textContent?.trim().substring(0, 50) || '';
          return {
            role, label,
            children: Array.from(el.children)
              .slice(0, 10)
              .map((c) => getTree(c, depth + 1))
              .filter((n): n is TreeNode => n !== null),
          };
        };
        return getTree(root, 0);
      }, [args?.selector || null]);

    case 'execute_javascript':
      return execInPage(tabId, (code: unknown) => {
        try {
          // eslint-disable-next-line no-eval
          const result = eval(code as string);
          return {
            result: typeof result === 'object' ? JSON.stringify(result, null, 2) : String(result),
          };
        } catch (e) {
          return { error: (e as Error).message };
        }
      }, [args.code]);

    case 'get_performance_metrics':
      return execInPage(tabId, () => {
        const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
        const paint = Object.fromEntries(
          performance.getEntriesByType('paint').map((e) => [e.name, Math.round(e.startTime)]),
        );
        const lcp = performance.getEntriesByType('largest-contentful-paint').pop();
        return {
          navigationTiming: nav ? {
            domContentLoaded: Math.round(nav.domContentLoadedEventEnd - nav.startTime),
            load: Math.round(nav.loadEventEnd - nav.startTime),
            ttfb: Math.round(nav.responseStart - nav.requestStart),
            dnsLookup: Math.round(nav.domainLookupEnd - nav.domainLookupStart),
            tcpConnect: Math.round(nav.connectEnd - nav.connectStart),
          } : null,
          paint,
          lcp: lcp ? Math.round(lcp.startTime) : null,
          url: location.href,
        };
      });

    case 'get_memory_info':
      return execInPage(tabId, () => {
        const m = (performance as unknown as { memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
        if (!m) return { error: 'performance.memory not available' };
        return {
          usedJSHeapMB: (m.usedJSHeapSize / 1e6).toFixed(2),
          totalJSHeapMB: (m.totalJSHeapSize / 1e6).toFixed(2),
          limitMB: (m.jsHeapSizeLimit / 1e6).toFixed(2),
        };
      });

    case 'get_resource_timings':
      return execInPage(tabId, (limit: unknown) =>
        performance.getEntriesByType('resource').slice(-(limit as number)).map((e) => ({
          name: e.name.split('?')[0],
          type: (e as PerformanceResourceTiming).initiatorType,
          durationMs: Math.round(e.duration),
          sizeBytes: (e as PerformanceResourceTiming).transferSize,
          cached:
            (e as PerformanceResourceTiming).transferSize === 0 &&
            (e as PerformanceResourceTiming).decodedBodySize > 0,
        })), [args?.limit || 20]);

    case 'get_local_storage':
      return execInPage(tabId, (key: unknown) => {
        if (key) return { [key as string]: localStorage.getItem(key as string) };
        const items: Record<string, string | null> = {};
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k) items[k] = localStorage.getItem(k);
        }
        return items;
      }, [args?.key]);

    case 'get_session_storage':
      return execInPage(tabId, (key: unknown) => {
        if (key) return { [key as string]: sessionStorage.getItem(key as string) };
        const items: Record<string, string | null> = {};
        for (let i = 0; i < sessionStorage.length; i++) {
          const k = sessionStorage.key(i);
          if (k) items[k] = sessionStorage.getItem(k);
        }
        return items;
      }, [args?.key]);

    case 'set_local_storage':
      return execInPage(tabId, (key: unknown, value: unknown) => {
        if (value === undefined || value === null) {
          localStorage.removeItem(key as string);
          return { deleted: key };
        }
        localStorage.setItem(key as string, String(value));
        return { set: key, value };
      }, [args.key, args?.value ?? null]);

    case 'get_page_info':
      return execInPage(tabId, () => ({
        url: location.href,
        title: document.title,
        referrer: document.referrer,
        lang: document.documentElement.lang,
        charset: document.characterSet,
        readyState: document.readyState,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        scroll: { x: window.scrollX, y: window.scrollY },
        document: {
          width: document.documentElement.scrollWidth,
          height: document.documentElement.scrollHeight,
        },
        devicePixelRatio: window.devicePixelRatio,
        online: navigator.onLine,
        userAgent: navigator.userAgent,
      }));

    case 'get_css_variables':
      return execInPage(tabId, (sel: unknown, prefix: unknown) => {
        const el = sel ? document.querySelector(sel as string) : document.documentElement;
        if (!el) return { error: `Element not found: ${sel}` };
        const styles = getComputedStyle(el);
        const vars: Record<string, string> = {};
        for (const prop of Array.from(styles)) {
          if (prop.startsWith('--') && (!prefix || prop.startsWith(prefix as string))) {
            vars[prop] = styles.getPropertyValue(prop).trim();
          }
        }
        return vars;
      }, [args?.selector ?? null, args?.prefix ?? null]);

    case 'highlight_element':
      return execInPage(tabId, (sel: unknown, color: unknown) => {
        const el = document.querySelector(sel as string) as HTMLElement | null;
        if (!el) return { error: `Element not found: ${sel}` };
        const prevOutline = el.style.outline;
        const prevOffset = el.style.outlineOffset;
        el.style.outline = `3px solid ${color || 'red'}`;
        el.style.outlineOffset = '2px';
        setTimeout(() => {
          el.style.outline = prevOutline;
          el.style.outlineOffset = prevOffset;
        }, 3000);
        return { highlighted: sel, color: color || 'red', duration: '3s' };
      }, [args.selector, args?.color ?? 'red']);

    case 'diagnose_css':
      return execInPage(tabId, (sel: unknown) => {
        const el = document.querySelector(sel as string) as HTMLElement | null;
        if (!el) return { error: `No element found for: ${sel}` };

        const cs = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        const parent = el.parentElement;
        const pcs = parent ? getComputedStyle(parent) : null;

        // ── Box model ──────────────────────────────────────────────────────
        const boxModel = {
          boundingRect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
          padding: { top: cs.paddingTop, right: cs.paddingRight, bottom: cs.paddingBottom, left: cs.paddingLeft },
          border: { top: cs.borderTopWidth, right: cs.borderRightWidth, bottom: cs.borderBottomWidth, left: cs.borderLeftWidth },
          margin: { top: cs.marginTop, right: cs.marginRight, bottom: cs.marginBottom, left: cs.marginLeft },
          boxSizing: cs.boxSizing,
        };

        // ── Visibility issues ──────────────────────────────────────────────
        const issues: string[] = [];
        if (cs.display === 'none') issues.push('display: none — element not rendered');
        if (cs.visibility === 'hidden') issues.push('visibility: hidden — invisible but occupies space');
        if (cs.opacity === '0') issues.push('opacity: 0 — fully transparent');
        if (rect.width === 0 && rect.height === 0) issues.push('zero dimensions — nothing to see');
        else if (rect.width === 0) issues.push('width is 0');
        else if (rect.height === 0) issues.push('height is 0');
        if (cs.overflow === 'hidden' || cs.overflowX === 'hidden' || cs.overflowY === 'hidden') {
          issues.push(`overflow: ${cs.overflow} on this element — children may be clipped`);
        }
        // Walk ancestors for overflow clip
        let anc = el.parentElement;
        while (anc && anc !== document.body) {
          const ac = getComputedStyle(anc);
          if (ac.overflow === 'hidden' || ac.overflowX === 'hidden' || ac.overflowY === 'hidden') {
            const ar = anc.getBoundingClientRect();
            const fullyOutside = rect.right < ar.left || rect.left > ar.right || rect.bottom < ar.top || rect.top > ar.bottom;
            if (fullyOutside) {
              const id = anc.id ? `#${anc.id}` : anc.className ? `.${anc.className.trim().split(/\s+/)[0]}` : anc.tagName.toLowerCase();
              issues.push(`Clipped by overflow:hidden ancestor (${id})`);
            }
          }
          anc = anc.parentElement;
        }
        if (cs.position === 'absolute' || cs.position === 'fixed') {
          if (cs.top === 'auto' && cs.bottom === 'auto' && cs.left === 'auto' && cs.right === 'auto') {
            issues.push(`position: ${cs.position} but no top/right/bottom/left set — may appear in unexpected position`);
          }
        }
        if (cs.zIndex !== 'auto' && cs.position === 'static') {
          issues.push('z-index has no effect on position: static elements');
        }

        // ── Applied CSS rules from stylesheets ────────────────────────────
        type CSSRuleInfo = { selector: string; source: string; properties: Record<string, string> };
        const appliedRules: CSSRuleInfo[] = [];
        try {
          for (const sheet of Array.from(document.styleSheets)) {
            let rules: CSSRuleList | null = null;
            try { rules = sheet.cssRules; } catch { continue; }
            for (const rule of Array.from(rules)) {
              if (!(rule instanceof CSSStyleRule)) continue;
              try {
                if (!el.matches(rule.selectorText)) continue;
              } catch { continue; }
              const props: Record<string, string> = {};
              for (let i = 0; i < rule.style.length; i++) {
                const p = rule.style[i];
                props[p] = rule.style.getPropertyValue(p) + (rule.style.getPropertyPriority(p) ? ' !important' : '');
              }
              if (Object.keys(props).length) {
                appliedRules.push({
                  selector: rule.selectorText,
                  source: sheet.href ? sheet.href.replace(location.origin, '') : (sheet.ownerNode as HTMLElement | null)?.id ? `<style#${(sheet.ownerNode as HTMLElement).id}>` : '<style>',
                  properties: props,
                });
              }
            }
          }
        } catch { /* ignore */ }

        // ── Layout context ─────────────────────────────────────────────────
        const layout: Record<string, string | undefined> = {
          display: cs.display,
          position: cs.position,
          float: cs.float !== 'none' ? cs.float : undefined,
          boxSizing: cs.boxSizing,
          parentDisplay: pcs?.display,
        };
        if (pcs?.display.includes('flex')) {
          layout.flexGrow = cs.flexGrow;
          layout.flexShrink = cs.flexShrink;
          layout.flexBasis = cs.flexBasis;
          layout.alignSelf = cs.alignSelf;
          layout.parentFlexDirection = pcs.flexDirection;
          layout.parentJustifyContent = pcs.justifyContent;
          layout.parentAlignItems = pcs.alignItems;
          layout.parentGap = pcs.gap;
        }
        if (pcs?.display.includes('grid')) {
          layout.gridColumn = cs.gridColumn;
          layout.gridRow = cs.gridRow;
          layout.alignSelf = cs.alignSelf;
          layout.justifySelf = cs.justifySelf;
          layout.parentGridTemplateColumns = pcs.gridTemplateColumns;
          layout.parentGridTemplateRows = pcs.gridTemplateRows;
          layout.parentGap = pcs.gap;
        }

        // ── Typography ─────────────────────────────────────────────────────
        const typography = {
          fontFamily: cs.fontFamily,
          fontSize: cs.fontSize,
          fontWeight: cs.fontWeight,
          lineHeight: cs.lineHeight,
          color: cs.color,
          textAlign: cs.textAlign,
          textOverflow: cs.textOverflow,
          whiteSpace: cs.whiteSpace,
          textDecoration: cs.textDecoration,
          letterSpacing: cs.letterSpacing,
        };

        // ── Stacking context ───────────────────────────────────────────────
        const stacking: Record<string, string | undefined> = {
          position: cs.position,
          zIndex: cs.zIndex,
          opacity: cs.opacity,
          transform: cs.transform !== 'none' ? cs.transform : undefined,
          willChange: cs.willChange !== 'auto' ? cs.willChange : undefined,
          isolation: cs.isolation !== 'auto' ? cs.isolation : undefined,
          mixBlendMode: cs.mixBlendMode !== 'normal' ? cs.mixBlendMode : undefined,
        };

        return {
          issues: issues.length ? issues : ['No obvious visibility issues detected'],
          boxModel,
          appliedRules: appliedRules.slice(0, 30),
          layout,
          typography,
          stacking,
        };
      }, [args.selector]);

    case 'get_page_errors':
      return execInPage(tabId, (limit: unknown) => {
        type ErrEntry = { type: string; message: string; timestamp: number };
        const w = window as unknown as { __aiDebugErrors?: ErrEntry[] };
        return { errors: (w.__aiDebugErrors || []).slice(-(Number(limit) || 20)) };
      }, [args?.limit ?? 20]);

    case 'get_cookies': {
      const tab = await chrome.tabs.get(tabId);
      const cookies = await chrome.cookies.getAll({ url: tab.url ?? '' });
      if (args?.name) return cookies.filter((c) => c.name === args.name);
      return cookies.map((c) => ({
        name: c.name,
        value: c.value,
        domain: c.domain,
        secure: c.secure,
        httpOnly: c.httpOnly,
      }));
    }

    case 'create_tool': {
      let parsedParams: Record<string, unknown> = {};
      if (args.parameters) {
        try {
          parsedParams = typeof args.parameters === 'string'
            ? JSON.parse(args.parameters)
            : args.parameters as Record<string, unknown>;
        } catch { /* fall back to empty */ }
      }
      const tool: CustomTool = {
        name: args.name as string,
        description: args.description as string,
        inputSchema: { type: 'object', properties: parsedParams },
        code: args.code as string,
      };
      const updated = [...customTools.filter((t) => t.name !== tool.name), tool];
      await saveCustomTools(updated);
      onCustomToolsChange(updated);
      return { ok: true, created: tool.name, message: `Tool "${tool.name}" saved and ready to use.` };
    }

    default: {
      // Custom tools (user-created)
      const customTool = customTools.find((t) => t.name === name);
      if (customTool) {
        return execInPage(tabId, (code: unknown, toolArgs: unknown) => {
          // eslint-disable-next-line no-new-func
          return new Function('args', code as string)(toolArgs);
        }, [customTool.code, args]);
      }
      // MCP server tools
      if (mcpTools.some((t) => t.name === name)) {
        const client = new MCPClient(settings.mcpUrl, settings.mcpAuthToken);
        await client.initialize();
        return client.callTool(name, args);
      }
      // navigator.modelContext page tools
      if (pageTools.some((t) => t.name === name)) {
        return callPageTool(tabId, name, args);
      }
      throw new Error(`Unknown tool: ${name}`);
    }
  }
};

// ── Panel component ───────────────────────────────────────────────────────────

export const Panel = () => {
  const tabId = useRef<number>(0);

  const [settings, setSettings] = useState<Settings | null>(null);
  const [enabledGroups, setEnabledGroups] = useState<Record<string, boolean>>({});
  const [tabHostname, setTabHostname] = useState('–');
  const [entries, setEntries] = useState<DisplayEntry[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<'idle' | 'ok' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; type: string } | null>(null);
  const [mcpStatus, setMcpStatus] = useState<{ text: string; ok: boolean | null }>({
    text: 'Not configured',
    ok: null,
  });
  const [mcpTools, setMcpTools] = useState<MCPTool[]>([]);
  const [customTools, setCustomTools] = useState<CustomTool[]>([]);
  const [webmcp, setWebmcp] = useState<WebMCPState>({
    available: false,
    pageTools: [],
    registered: false,
    hasModel: false,
  });

  const portRef = useRef<chrome.runtime.Port | null>(null);
  const draftIdRef = useRef<string | null>(null);
  const conversationRef = useRef<Message[]>([]);
  const networkLogRef = useRef<NetworkEntry[]>([]);
  const settingsRef = useRef<Settings | null>(null);
  const enabledGroupsRef = useRef<Record<string, boolean>>({});
  const mcpToolsRef = useRef<MCPTool[]>([]);
  const customToolsRef = useRef<CustomTool[]>([]);
  const webmcpRef = useRef<WebMCPState>(webmcp);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [collapsedTools, setCollapsedTools] = useState<Set<string>>(new Set());

  // Keep refs in sync with state
  settingsRef.current = settings;
  enabledGroupsRef.current = enabledGroups;
  mcpToolsRef.current = mcpTools;
  customToolsRef.current = customTools;
  webmcpRef.current = webmcp;

  // ── Helpers ───────────────────────────────────────────────────────────────

  const updateHostname = useCallback((id: number) => {
    chrome.tabs.get(id, (tab) => {
      if (chrome.runtime.lastError || !tab?.url) return;
      try { setTabHostname(new URL(tab.url).hostname); } catch { /* ignore */ }
    });
  }, []);

  // ── Init ──────────────────────────────────────────────────────────────────

  useEffect(() => {
    (async () => {
      // Resolve active tab — DevTools context exposes inspectedWindow, side panel uses tabs API.
      try {
        const devtoolsId = chrome.devtools?.inspectedWindow?.tabId;
        if (devtoolsId) {
          tabId.current = devtoolsId;
        } else {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          if (tab?.id) tabId.current = tab.id;
        }
      } catch { /* stay at 0 */ }

      let s = await getSettings();
      if (s.provider === 'mcp') {
        await saveSettings({ provider: 'claude' });
        s = { ...s, provider: 'claude' };
      }
      setSettings(s);
      setEnabledGroups({ ...s.tools });

      setupNetworkCapture();
      setupConsoleCapture();
      setupErrorCapture();

      if (tabId.current) updateHostname(tabId.current);

      const savedCustomTools = await getCustomTools();
      setCustomTools(savedCustomTools);

      await Promise.all([refreshMCPStatus(s), refreshWebMCPStatus()]);
    })();

    // Keep tab ID current when user switches tabs (side panel stays open across tabs).
    const onActivated = ({ tabId: id }: chrome.tabs.TabActiveInfo) => {
      tabId.current = id;
      updateHostname(id);
    };
    chrome.tabs.onActivated.addListener(onActivated);

    chrome.storage.onChanged.addListener(async () => {
      const s = await getSettings();
      setSettings(s);
      setEnabledGroups({ ...s.tools });
    });

    return () => { chrome.tabs.onActivated.removeListener(onActivated); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [entries]);

  // ── Network & console capture ─────────────────────────────────────────────

  const setupNetworkCapture = () => {
    try {
      chrome.devtools.network.onRequestFinished.addListener((req) => {
        networkLogRef.current = [
          ...networkLogRef.current,
          {
            url: req.request.url,
            method: req.request.method,
            status: req.response.status,
            statusText: req.response.statusText,
            type: (req as unknown as { type?: string }).type || 'other',
            duration: req.time?.toFixed(1),
            size: req.response.bodySize,
            requestHeaders: req.request.headers?.slice(0, 10),
            responseHeaders: req.response.headers?.slice(0, 10),
          },
        ].slice(-200);
      });
    } catch { /* not in devtools context */ }
  };

  const setupConsoleCapture = () => {
    if (!tabId.current) return;
    chrome.scripting
      .executeScript({
        target: { tabId: tabId.current },
        world: 'MAIN',
        func: () => {
          const w = window as unknown as { __aiDebugConsoleSetup?: boolean; __aiDebugLogs?: unknown[] };
          if (w.__aiDebugConsoleSetup) return;
          w.__aiDebugConsoleSetup = true;
          w.__aiDebugLogs = [];
          const methods = ['log', 'warn', 'error', 'info', 'debug'] as const;
          methods.forEach((m) => {
            const orig = console[m].bind(console);
            (console[m] as unknown) = (...args: unknown[]) => {
              (w.__aiDebugLogs as unknown[]).push({
                level: m,
                message: args
                  .map((a) => {
                    try {
                      return typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a);
                    } catch { return String(a); }
                  })
                  .join(' '),
                timestamp: Date.now(),
              });
              if ((w.__aiDebugLogs as unknown[]).length > 500) {
                (w.__aiDebugLogs as unknown[]).shift();
              }
              orig(...args);
            };
          });
        },
      })
      .catch(() => { /* ignore — may fail on restricted pages */ });
  };

  const setupErrorCapture = () => {
    if (!tabId.current) return;
    chrome.scripting
      .executeScript({
        target: { tabId: tabId.current },
        world: 'MAIN',
        func: () => {
          const w = window as unknown as { __aiDebugErrorsSetup?: boolean; __aiDebugErrors?: unknown[] };
          if (w.__aiDebugErrorsSetup) return;
          w.__aiDebugErrorsSetup = true;
          w.__aiDebugErrors = [];

          const push = (entry: unknown) => {
            (w.__aiDebugErrors as unknown[]).push(entry);
            if ((w.__aiDebugErrors as unknown[]).length > 100) (w.__aiDebugErrors as unknown[]).shift();
          };

          window.addEventListener('error', (e) => {
            push({
              type: 'error',
              message: e.message,
              source: e.filename,
              line: e.lineno,
              column: e.colno,
              stack: (e.error as Error | null)?.stack,
              timestamp: Date.now(),
            });
          });

          window.addEventListener('unhandledrejection', (e) => {
            push({
              type: 'unhandledRejection',
              message: String(e.reason),
              stack: (e.reason as Error | null)?.stack,
              timestamp: Date.now(),
            });
          });
        },
      })
      .catch(() => { /* ignore — may fail on restricted pages */ });
  };

  // ── MCP & WebMCP ──────────────────────────────────────────────────────────

  const refreshMCPStatus = useCallback(async (s?: Settings) => {
    const cfg = s ?? settingsRef.current;
    if (!cfg?.mcpUrl) {
      setMcpStatus({ text: 'No URL configured', ok: null });
      return;
    }
    setMcpStatus({ text: 'Connecting…', ok: null });
    const res = await chrome.runtime.sendMessage({ type: 'fetch_mcp_tools', settings: cfg });
    if (res.ok) {
      setMcpTools(res.tools);
      setMcpStatus({
        text: `✓ ${res.tools.length} tool${res.tools.length !== 1 ? 's' : ''} from MCP`,
        ok: true,
      });
    } else {
      setMcpTools([]);
      setMcpStatus({ text: res.error || 'Connection failed', ok: false });
    }
  }, []);

  const refreshWebMCPStatus = useCallback(async () => {
    if (!tabId.current) return;
    const info = await detectWebMCP(tabId.current);
    const hasModel = info.hasPrompt ?? false;

    if (!info.available) {
      setWebmcp({ available: false, pageTools: [], registered: false, hasModel: false });
      return;
    }

    const pageTools = await getPageTools(tabId.current);
    const toolDefs = Object.entries(TOOL_GROUPS)
      .filter(([key]) => enabledGroupsRef.current[key])
      .flatMap(([, group]) => group.tools);
    const registered = await registerDebugTools(tabId.current, toolDefs);
    await setupToolCallBridge(tabId.current);

    setWebmcp({ available: true, pageTools, registered, hasModel });
  }, []);

  // ── Connection validation ─────────────────────────────────────────────────

  const validateConnection = async () => {
    setConnectionStatus('idle');
    showToast('Testing connection…');
    const res = await chrome.runtime.sendMessage({
      type: 'validate_connection',
      settings: settingsRef.current,
    });
    if (res.ok) {
      setConnectionStatus('ok');
      showToast('Connection OK ✓', 'success');
    } else {
      setConnectionStatus('error');
      showToast(`Error: ${res.error}`, 'error');
    }
  };

  // ── Chat ──────────────────────────────────────────────────────────────────

  const appendChunk = useCallback((text: string) => {
    setEntries((prev) => {
      if (!draftIdRef.current) {
        const id = crypto.randomUUID();
        draftIdRef.current = id;
        return [...prev, { id, kind: 'assistant', text, thoughtText: '', draft: true }];
      }
      return prev.map((e) =>
        e.id === draftIdRef.current && e.kind === 'assistant'
          ? { ...e, text: e.text + text }
          : e,
      );
    });
  }, []);

  const appendThought = useCallback((text: string) => {
    setEntries((prev) => {
      if (!draftIdRef.current) {
        const id = crypto.randomUUID();
        draftIdRef.current = id;
        return [...prev, { id, kind: 'assistant', text: '', thoughtText: text, draft: true }];
      }
      return prev.map((e) =>
        e.id === draftIdRef.current && e.kind === 'assistant'
          ? { ...e, thoughtText: e.thoughtText + text }
          : e,
      );
    });
  }, []);

  const finalizeAssistant = useCallback(() => {
    if (!draftIdRef.current) return;
    const draftId = draftIdRef.current;
    setEntries((prev) =>
      prev.map((e) => (e.id === draftId && e.kind === 'assistant' ? { ...e, draft: false } : e)),
    );
    // Capture text for conversation history
    setEntries((prev) => {
      const draft = prev.find((e) => e.id === draftId && e.kind === 'assistant') as AssistantEntry | undefined;
      if (draft?.text) {
        conversationRef.current = [
          ...conversationRef.current,
          { role: 'assistant', content: draft.text },
        ];
      }
      return prev;
    });
    draftIdRef.current = null;
  }, []);

  const handleToolCall = useCallback(async (tc: ToolCall) => {
    const displayId = `tool-display-${tc.id}`;
    setEntries((prev) => [
      ...prev,
      { id: displayId, kind: 'tool-call', toolId: tc.id, name: tc.name, args: tc.args, status: 'running' },
    ]);

    let result: unknown;
    try {
      result = await executeTool(
        tc.name,
        tc.args,
        tabId.current,
        networkLogRef.current,
        mcpToolsRef.current,
        webmcpRef.current.pageTools,
        settingsRef.current!,
        customToolsRef.current,
        (updated) => {
          setCustomTools(updated);
          customToolsRef.current = updated;
        },
      );
      setEntries((prev) =>
        prev.map((e) =>
          e.id === displayId ? { ...e, status: 'success' as const, result } : e,
        ),
      );
    } catch (e) {
      result = { error: (e as Error).message };
      setEntries((prev) =>
        prev.map((entry) =>
          entry.id === displayId ? { ...entry, status: 'error' as const, result } : entry,
        ),
      );
    }

    portRef.current?.postMessage({ type: 'tool_result', id: tc.id, name: tc.name, result });
  }, []);

  const handlePortMessage = useCallback(
    (msg: Record<string, unknown>) => {
      switch (msg.type) {
        case 'chunk':
          appendChunk(msg.text as string);
          break;

        case 'thought_chunk':
          appendThought(msg.text as string);
          break;

        case 'tool_call':
          handleToolCall(msg.toolCall as ToolCall);
          break;

        case 'tool_loop_continue':
          finalizeAssistant();
          draftIdRef.current = null;
          break;

        case 'done':
          finalizeAssistant();
          if (msg.finalMessages) {
            conversationRef.current = msg.finalMessages as Message[];
          }
          setIsLoading(false);
          break;

        case 'error':
          finalizeAssistant();
          setError(msg.message as string);
          setIsLoading(false);
          break;
      }
    },
    [appendChunk, finalizeAssistant, handleToolCall],
  );

  const sendMessage = async (text: string) => {
    if (!text.trim() || isLoading) return;

    const s = settingsRef.current;
    if (s?.provider === 'claude' && !s.claudeApiKey) {
      setError('No Claude API key set. Add it in ⚙️ Settings → MCP Server section (or Claude tab). Alternatively, switch provider to window.ai (no key needed).');
      return;
    }
    if (s?.provider === 'gemini' && !s.geminiApiKey) {
      setError('No Gemini API key set. Add it in ⚙️ Settings → Gemini tab. Alternatively, switch provider to window.ai (no key needed).');
      return;
    }

    setEntries((prev) => [...prev, { id: crypto.randomUUID(), kind: 'user', text }]);
    conversationRef.current = [
      ...conversationRef.current,
      { role: 'user', content: text },
    ];
    setIsLoading(true);

    if (settingsRef.current?.provider === 'navigator-modelcontext') {
      await sendViaModelContext(text);
      return;
    }

    const port = chrome.runtime.connect({ name: 'ai-chat' });
    portRef.current = port;
    port.onMessage.addListener(handlePortMessage);
    port.onDisconnect.addListener(() => {
      setIsLoading(false);
      finalizeAssistant();
    });

    const allExtraTools = [
      ...mcpToolsRef.current,
      ...webmcpRef.current.pageTools,
      ...customToolsRef.current,
      CREATE_TOOL_DEF,
    ];

    port.postMessage({
      type: 'chat_request',
      settings: settingsRef.current,
      conversationMessages: conversationRef.current,
      enabledGroups: enabledGroupsRef.current,
      mcpTools: allExtraTools,
      webmcp: {
        available: webmcpRef.current.available,
        pageTools: webmcpRef.current.pageTools.map((t) => ({
          name: t.name,
          description: t.description,
        })),
      },
    });
  };

  const sendViaModelContext = async (userText: string) => {
    if (!webmcpRef.current.available) {
      setError('navigator.modelContext not available on this page.');
      setIsLoading(false);
      return;
    }

    try {
      await chatViaModelContext(
        tabId.current,
        userText,
        settingsRef.current?.systemPrompt ?? '',
        (chunk) => { if (chunk.type === 'text') appendChunk(chunk.text); },
      );
      finalizeAssistant();
    } catch (e) {
      setError((e as Error).message);
      finalizeAssistant();
    }
    setIsLoading(false);
  };

  const clearConversation = () => {
    conversationRef.current = [];
    setEntries([]);
    portRef.current?.disconnect();
    portRef.current = null;
    draftIdRef.current = null;
    setIsLoading(false);
  };

  // ── Tool toggles ──────────────────────────────────────────────────────────

  const toggleGroup = async (key: string, value: boolean) => {
    const next = { ...enabledGroupsRef.current, [key]: value };
    setEnabledGroups(next);
    await saveSettings({ tools: next as Settings['tools'] });
  };

  // ── Toast ─────────────────────────────────────────────────────────────────

  const showToast = (text: string, type = '') => {
    setToast({ text, type });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3000);
  };

  // ── Copy button handler (for dangerouslySetInnerHTML markdown) ────────────

  const handleMessagesClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.classList.contains('copy-btn')) {
      const code = decodeURIComponent(target.dataset.code ?? '');
      navigator.clipboard.writeText(code).then(() => {
        target.textContent = 'Copied!';
        setTimeout(() => { target.textContent = 'Copy'; }, 1500);
      });
    }
  };

  // ── Render ────────────────────────────────────────────────────────────────

  const providerBadge = settings
    ? settings.provider === 'claude'
      ? `Claude · ${settings.claudeModel}`
      : settings.provider === 'gemini'
        ? `Gemini · ${settings.geminiModel}`
        : settings.provider === 'mcp'
          ? 'MCP server'
          : settings.provider === 'window-ai'
            ? 'window.ai'
            : 'navigator.modelContext'
    : 'Not configured';

  const webmcpStatusText = (() => {
    if (!webmcp.available) return 'Detecting…';
    const parts = ['✓ Available'];
    if (webmcp.hasModel) parts.push('model API');
    if (webmcp.pageTools.length) parts.push(`${webmcp.pageTools.length} page tools`);
    if (webmcp.registered) parts.push('debug tools registered');
    return parts.join(' · ');
  })();

  return (
    <div id="app">
      {/* Header */}
      <header id="header">
        <span className="logo">AI Debug</span>
        <span className="provider-badge">{providerBadge}</span>
        <span className="spacer" />
        <span className={`status-dot ${connectionStatus === 'idle' ? '' : connectionStatus}`} />
        <button className="btn-icon" onClick={validateConnection} title="Test connection">
          ⚡ Test
        </button>
        <button
          className="btn-icon"
          onClick={() => chrome.runtime.sendMessage({ type: 'open_settings' })}
          title="Open settings"
        >
          ⚙️
        </button>
      </header>

      {/* Error banner */}
      <div id="error-banner" className={error ? 'show' : ''}>
        <span>{error}</span>
        <button onClick={() => setError(null)}>✕</button>
      </div>

      {/* Sidebar */}
      <aside id="sidebar">
        <h2>Debug Tools</h2>
        {Object.entries(TOOL_GROUPS).map(([key, group]) => (
          <div key={key} className="tool-group">
            <label className="tool-toggle">
              <span className="icon">{group.icon}</span>
              <span className="label">{group.label}</span>
              <label className="toggle-switch">
                <input
                  type="checkbox"
                  checked={enabledGroups[key] ?? false}
                  onChange={(e) => toggleGroup(key, e.target.checked)}
                />
                <span className="slider" />
              </label>
            </label>
            <div className="tool-desc">{group.description}</div>
          </div>
        ))}

        {/* WebMCP section */}
        <div id="webmcp-section">
          <h2>navigator.modelContext</h2>
          <div
            className={`webmcp-status ${
              webmcp.available ? 'ok' : 'unavailable'
            }`}
          >
            {webmcpStatusText}
          </div>
          {webmcp.pageTools.length > 0 && (
            <div>
              <div className="tool-section-label">Page tools (navigator.modelContext)</div>
              {webmcp.pageTools.map((t) => (
                <div key={t.name} className="page-tool-item" title={t.description}>
                  <span className="page-tool-icon">🔌</span>
                  <span className="page-tool-name">{t.name}</span>
                </div>
              ))}
            </div>
          )}
          <button id="btn-refresh-webmcp" onClick={refreshWebMCPStatus}>↻ Refresh</button>
        </div>

        {/* MCP section */}
        <div id="mcp-section">
          <h2>MCP Server</h2>
          <div id="mcp-status" className={mcpStatus.ok === true ? 'ok' : mcpStatus.ok === false ? 'error' : ''}>
            {mcpStatus.text}
          </div>
          <button id="btn-refresh-mcp" onClick={() => refreshMCPStatus()}>↻ Refresh tools</button>
        </div>

        {customTools.length > 0 && (
          <div id="custom-tools-section">
            <h2>Custom Tools</h2>
            {customTools.map((t) => (
              <div key={t.name} className="custom-tool-item" title={t.description}>
                <span className="custom-tool-name">{t.name}</span>
                <button
                  className="btn-delete-tool"
                  title="Delete tool"
                  onClick={async () => {
                    const updated = customTools.filter((x) => x.name !== t.name);
                    await saveCustomTools(updated);
                    setCustomTools(updated);
                  }}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
      </aside>

      {/* Chat area */}
      <main id="chat-area">
        <div id="messages" onClick={handleMessagesClick}>
          {entries.length === 0 && (
            <div id="welcome">
              <div className="big-icon">🤖</div>
              <h3>AI Debug Assistant</h3>
              <p>
                Enable tools in the sidebar, then ask anything about the current page. I can inspect
                the DOM, read network requests, check console logs, and more.
              </p>
              <p style={{ marginTop: 12, fontSize: 11 }}>
                Configure your API key in ⚙️ Settings to get started.
              </p>
            </div>
          )}

          {entries.map((entry) => {
            if (entry.kind === 'user') {
              return (
                <div key={entry.id} className="message user">
                  <div className="role-label">You</div>
                  <div className="bubble">{entry.text}</div>
                </div>
              );
            }

            if (entry.kind === 'assistant') {
              return (
                <div key={entry.id} className="message assistant">
                  <div className="role-label">Assistant</div>
                  {entry.thoughtText && (
                    <ThinkingBlock text={entry.thoughtText} thinking={entry.draft && !entry.text} />
                  )}
                  {entry.draft && !entry.text && !entry.thoughtText ? (
                    <div className="bubble">
                      <span className="typing-dots">
                        {' '}<span className="typing-dot" />
                        <span className="typing-dot" />
                        <span className="typing-dot" />
                      </span>
                    </div>
                  ) : entry.text ? (
                    <div
                      className="bubble"
                      dangerouslySetInnerHTML={{
                        __html:
                          renderMarkdown(entry.text) +
                          (entry.draft
                            ? '<span class="typing-dots"> <span class="typing-dot"></span><span class="typing-dot"></span><span class="typing-dot"></span></span>'
                            : ''),
                      }}
                    />
                  ) : null}
                </div>
              );
            }

            if (entry.kind === 'tool-call') {
              const resultStr =
                entry.result !== undefined
                  ? typeof entry.result === 'string'
                    ? entry.result
                    : JSON.stringify(entry.result, null, 2)
                  : '';
              const isCollapsed = collapsedTools.has(entry.id);
              return (
                <div key={entry.id} className="tool-call-block">
                  <div
                    className="tool-call-header"
                    onClick={() =>
                      setCollapsedTools((prev) => {
                        const next = new Set(prev);
                        if (next.has(entry.id)) next.delete(entry.id);
                        else next.add(entry.id);
                        return next;
                      })
                    }
                  >
                    <span>🔧</span>
                    <span className="tool-name">{entry.name}</span>
                    <span className="tool-status">
                      {entry.status === 'running'
                        ? 'Running…'
                        : entry.status === 'success'
                          ? '✓ Done'
                          : '✗ Error'}
                    </span>
                  </div>
                  <div className={`tool-call-body ${isCollapsed ? 'collapsed' : ''}`}>
                    {JSON.stringify(entry.args, null, 2)}
                  </div>
                  {entry.result !== undefined && (
                    <div className="tool-result-body">
                      {resultStr.length > 3000
                        ? resultStr.substring(0, 3000) + '\n… (truncated)'
                        : resultStr}
                    </div>
                  )}
                </div>
              );
            }

            return null;
          })}
          <div ref={messagesEndRef} />
        </div>

        {/* Input */}
        <div id="input-area">
          <InputArea
            isLoading={isLoading}
            onSend={sendMessage}
            onClear={clearConversation}
          />
          <div id="input-hint">
            Inspecting tab: <span>{tabHostname}</span>
          </div>
        </div>
      </main>

      {/* Toast */}
      <div id="toast" className={toast ? `show ${toast.type}` : ''}>
        {toast?.text}
      </div>
    </div>
  );
};

// ── ThinkingBlock sub-component ───────────────────────────────────────────────

const ThinkingBlock = ({ text, thinking }: { text: string; thinking: boolean }) => {
  const [expanded, setExpanded] = useState(true);

  // Auto-collapse when the model finishes thinking and starts responding
  useEffect(() => {
    if (!thinking) setExpanded(false);
  }, [thinking]);

  return (
    <div className={`thinking-block ${thinking ? 'thinking-active' : ''}`}>
      <button className="thinking-header" onClick={() => setExpanded((e) => !e)}>
        <span className={`thinking-spinner ${thinking ? 'spinning' : ''}`}>◌</span>
        <span>{thinking ? 'Thinking…' : 'Thought process'}</span>
        <span className="thinking-toggle">{expanded ? '▾' : '▸'}</span>
      </button>
      {expanded && <div className="thinking-body">{text}</div>}
    </div>
  );
};

// ── InputArea sub-component ───────────────────────────────────────────────────

type InputAreaProps = {
  isLoading: boolean;
  onSend: (text: string) => void;
  onClear: () => void;
};

const InputArea = ({ isLoading, onSend, onClear }: InputAreaProps) => {
  const [value, setValue] = useState('');

  const submit = () => {
    if (!value.trim() || isLoading) return;
    onSend(value.trim());
    setValue('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div id="input-row">
      <textarea
        id="user-input"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="Ask anything about this page… (Enter to send, Shift+Enter for newline)"
        rows={1}
        disabled={isLoading}
      />
      <button id="btn-clear" onClick={onClear} title="Clear conversation">🗑</button>
      <button id="btn-send" onClick={submit} disabled={isLoading} title="Send (Enter)">➤</button>
    </div>
  );
};
