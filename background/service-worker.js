/**
 * Background service worker.
 *
 * Responsibilities:
 * - Receive chat requests from the DevTools panel via a Port
 * - Stream AI responses back via the same Port
 * - Coordinate the tool-call loop (panel executes tools, SW continues chat)
 * - Handle settings/validation requests from popup and settings pages
 */

import { AIClient, buildClaudeAssistantMessage, buildClaudeToolResultMessage, buildGeminiFunctionResponse } from '../lib/ai-client.js';
import { MCPClient } from '../lib/mcp-client.js';
import { buildClaudeTools, buildGeminiTools } from '../lib/tools-registry.js';

// ── Port-based chat handler ───────────────────────────────────────────────────

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'ai-chat') return;

  const pendingToolResults = new Map(); // toolCallId → resolve fn

  port.onMessage.addListener(async (msg) => {
    if (msg.type === 'chat_request') {
      handleChatRequest(port, msg, pendingToolResults);
    } else if (msg.type === 'tool_result') {
      const resolve = pendingToolResults.get(msg.id);
      if (resolve) {
        resolve({ id: msg.id, name: msg.name, result: msg.result });
        pendingToolResults.delete(msg.id);
      }
    }
  });

  port.onDisconnect.addListener(() => {
    pendingToolResults.clear();
  });
});

async function handleChatRequest(port, request, pendingToolResults) {
  const { settings, conversationMessages, enabledGroups, mcpTools } = request;

  const send = (msg) => {
    try { port.postMessage(msg); } catch { /* port disconnected */ }
  };

  try {
    const client = new AIClient(settings);
    const provider = settings.provider;

    // Build tool definitions from enabled groups + optional MCP tools
    let tools = [];
    if (provider === 'claude') {
      tools = buildClaudeTools(enabledGroups);
      if (mcpTools?.length) {
        tools = [...tools, ...MCPClient.toClaudeTools(mcpTools)];
      }
    } else if (provider === 'gemini') {
      tools = buildGeminiTools(enabledGroups);
      if (mcpTools?.length) {
        tools = [...tools, ...MCPClient.toGeminiTools(mcpTools)];
      }
    }

    let messages = [...conversationMessages];

    // Agentic loop: continue until the model stops calling tools
    while (true) {
      const result = await client.chat(messages, tools, (chunk) => {
        if (chunk.type === 'text') send({ type: 'chunk', text: chunk.text });
      });

      const { text, toolCalls } = result;

      if (toolCalls.length === 0) {
        // No tool calls — done
        if (provider === 'claude') {
          messages.push({ role: 'assistant', content: text });
        }
        send({ type: 'done', finalMessages: messages });
        break;
      }

      // Append assistant message with tool calls
      if (provider === 'claude') {
        messages.push(buildClaudeAssistantMessage(text, toolCalls));
      } else if (provider === 'gemini') {
        messages.push({
          role: 'model',
          parts: [
            ...(text ? [{ text }] : []),
            ...toolCalls.map(tc => ({ functionCall: { name: tc.name, args: tc.args } })),
          ],
        });
      }

      // Ask panel to execute each tool call, collect results
      const toolResults = [];
      for (const tc of toolCalls) {
        send({ type: 'tool_call', toolCall: tc });

        const resultPromise = new Promise((resolve) => {
          pendingToolResults.set(tc.id, resolve);
        });

        const resolved = await resultPromise;
        toolResults.push(resolved);
        send({ type: 'tool_result_ack', id: tc.id });
      }

      // Append tool results to conversation
      if (provider === 'claude') {
        messages.push(buildClaudeToolResultMessage(toolResults));
      } else if (provider === 'gemini') {
        messages.push(buildGeminiFunctionResponse(toolResults));
      }

      send({ type: 'tool_loop_continue' });
    }
  } catch (err) {
    send({ type: 'error', message: err.message });
  }
}

// ── One-shot message handlers ─────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'validate_connection') {
    handleValidateConnection(msg.settings).then(sendResponse);
    return true; // keep channel open for async response
  }

  if (msg.type === 'fetch_mcp_tools') {
    handleFetchMCPTools(msg.settings).then(sendResponse);
    return true;
  }

  if (msg.type === 'open_settings') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
  }
});

async function handleValidateConnection(settings) {
  const client = new AIClient(settings);
  return client.validate();
}

async function handleFetchMCPTools(settings) {
  const client = new MCPClient(settings.mcpUrl, settings.mcpAuthToken);
  try {
    await client.initialize();
    const tools = await client.listTools();
    return { ok: true, tools };
  } catch (e) {
    return { ok: false, error: e.message, tools: [] };
  }
}

// ── Side panel opener ─────────────────────────────────────────────────────────

chrome.action.onClicked.addListener(async (tab) => {
  await chrome.sidePanel.open({ tabId: tab.id });
});
