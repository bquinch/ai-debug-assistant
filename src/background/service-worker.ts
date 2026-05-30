import {
  AIClient,
  buildClaudeAssistantMessage,
  buildClaudeToolResultMessage,
  buildGeminiFunctionResponse,
} from '../lib/ai-client';
import { MCPClient } from '../lib/mcp-client';
import { buildClaudeTools, buildGeminiTools } from '../lib/tools-registry';
import type { Settings, Message, ToolCall } from '../lib/types';

type ToolResult = { id: string; name: string; result: unknown };

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'ai-chat') return;

  const pendingToolResults = new Map<string, (result: ToolResult) => void>();

  port.onMessage.addListener(async (msg: Record<string, unknown>) => {
    if (msg.type === 'chat_request') {
      handleChatRequest(port, msg as ChatRequest, pendingToolResults);
    } else if (msg.type === 'tool_result') {
      const m = msg as { type: string; id: string; name: string; result: unknown };
      const resolve = pendingToolResults.get(m.id);
      if (resolve) {
        resolve({ id: m.id, name: m.name, result: m.result });
        pendingToolResults.delete(m.id);
      }
    }
  });

  port.onDisconnect.addListener(() => {
    pendingToolResults.clear();
  });
});

type ChatRequest = {
  type: 'chat_request';
  settings: Settings;
  conversationMessages: Message[];
  enabledGroups: Record<string, boolean>;
  mcpTools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
  webmcp?: {
    available: boolean;
    pageTools: Array<{ name: string; description: string }>;
  };
};

// Describe the inspected page's navigator.modelContext (WebMCP) state so the
// model understands the concept and can report which page-provided tools exist.
const buildWebMCPContext = (webmcp: ChatRequest['webmcp']): string => {
  if (!webmcp) return '';
  if (!webmcp.available) {
    return 'WebMCP context: navigator.modelContext (WebMCP) is NOT available on the current page, so the page provides no WebMCP tools.';
  }
  if (webmcp.pageTools.length === 0) {
    return 'WebMCP context: navigator.modelContext (WebMCP) is available on the current page, but the page has not registered any WebMCP tools.';
  }
  const list = webmcp.pageTools
    .map((t) => `- ${t.name}: ${t.description || '(no description)'}`)
    .join('\n');
  return [
    `WebMCP context: the current page exposes ${webmcp.pageTools.length} tool(s) via navigator.modelContext (also called "WebMCP" / "web MCP" tools).`,
    'These page-provided tools are included in your available tools alongside the built-in debugging tools and can be called directly:',
    list,
  ].join('\n');
};

const send = (port: chrome.runtime.Port, msg: unknown) => {
  try {
    port.postMessage(msg);
  } catch {
    // port disconnected
  }
};

const handleChatRequest = async (
  port: chrome.runtime.Port,
  request: ChatRequest,
  pendingToolResults: Map<string, (result: ToolResult) => void>,
) => {
  const { settings, conversationMessages, enabledGroups, mcpTools } = request;

  try {
    const webmcpContext = buildWebMCPContext(request.webmcp);
    const effectiveSettings: Settings = webmcpContext
      ? { ...settings, systemPrompt: `${settings.systemPrompt}\n\n${webmcpContext}` }
      : settings;

    const client = new AIClient(effectiveSettings);
    const provider = settings.provider;

    let tools: unknown[] = [];
    if (provider === 'claude') {
      tools = buildClaudeTools(enabledGroups);
      if (mcpTools?.length) tools = [...tools, ...MCPClient.toClaudeTools(mcpTools)];
    } else if (provider === 'gemini') {
      tools = buildGeminiTools(enabledGroups);
      if (mcpTools?.length) tools = [...tools, ...MCPClient.toGeminiTools(mcpTools)];
    }

    const messages: Message[] = [...conversationMessages];

    while (true) {
      const result = await client.chat(messages, tools, (chunk) => {
        if (chunk.type === 'text') send(port, { type: 'chunk', text: chunk.text });
        else if (chunk.type === 'thought') send(port, { type: 'thought_chunk', text: chunk.text });
      });

      const { text, toolCalls } = result;

      if (toolCalls.length === 0) {
        if (provider === 'claude') {
          messages.push({ role: 'assistant', content: text });
        }
        send(port, { type: 'done', finalMessages: messages });
        break;
      }

      if (provider === 'claude') {
        messages.push(buildClaudeAssistantMessage(text, toolCalls));
      } else if (provider === 'gemini') {
        messages.push({
          role: 'assistant',
          content: JSON.stringify([
            ...(text ? [{ text }] : []),
            ...toolCalls.map((tc: ToolCall) => ({
              functionCall: { name: tc.name, args: tc.args },
            })),
          ]),
        });
      }

      const toolResults: ToolResult[] = [];
      for (const tc of toolCalls) {
        send(port, { type: 'tool_call', toolCall: tc });

        const resultPromise = new Promise<ToolResult>((resolve) => {
          pendingToolResults.set(tc.id, resolve);
        });

        const resolved = await resultPromise;
        toolResults.push(resolved);
        send(port, { type: 'tool_result_ack', id: tc.id });
      }

      if (provider === 'claude') {
        messages.push(buildClaudeToolResultMessage(toolResults));
      } else if (provider === 'gemini') {
        messages.push(buildGeminiFunctionResponse(toolResults));
      }

      send(port, { type: 'tool_loop_continue' });
    }
  } catch (err) {
    send(port, { type: 'error', message: (err as Error).message });
  }
};

chrome.runtime.onMessage.addListener(
  (
    msg: { type: string; settings?: Settings },
    _sender,
    sendResponse: (response: unknown) => void,
  ) => {
    if (msg.type === 'validate_connection' && msg.settings) {
      const client = new AIClient(msg.settings);
      client.validate().then(sendResponse);
      return true;
    }

    if (msg.type === 'fetch_mcp_tools' && msg.settings) {
      const { mcpUrl, mcpAuthToken } = msg.settings;
      const client = new MCPClient(mcpUrl, mcpAuthToken);
      client
        .initialize()
        .then(() => client.listTools())
        .then((tools) => sendResponse({ ok: true, tools }))
        .catch((e: Error) => sendResponse({ ok: false, error: e.message, tools: [] }));
      return true;
    }

    if (msg.type === 'open_settings') {
      chrome.runtime.openOptionsPage();
      sendResponse({ ok: true });
    }
  },
);

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id) await chrome.sidePanel.open({ tabId: tab.id });
});
