/**
 * WebMCP / navigator.modelContext integration.
 *
 * navigator.modelContext is the emerging Web Model Context Protocol API that
 * lets browser pages register tools for AI models and discover AI capabilities
 * provided by the browser.
 *
 * Spec: https://github.com/webmcp/webmcp
 *
 * This module handles three things:
 *  1. DETECT — check if navigator.modelContext is available in the inspected tab
 *  2. REGISTER — push the extension's debug tools INTO navigator.modelContext so
 *     any page-level AI can call them
 *  3. DISCOVER — read tools/capabilities the PAGE has registered via
 *     navigator.modelContext so the extension AI can call them too
 *  4. PROMPT — if navigator.modelContext exposes a model API, use it for chat
 */

/**
 * Detect whether navigator.modelContext is available in the given tab.
 * Runs in the page's MAIN world so it sees the real navigator object.
 */
export async function detectWebMCP(tabId) {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        if (!('modelContext' in navigator)) return { available: false };
        const ctx = navigator.modelContext;
        return {
          available: true,
          hasTools: typeof ctx.tools !== 'undefined',
          hasRegisterTool: typeof ctx.registerTool === 'function',
          hasPrompt: typeof ctx.prompt === 'function' || typeof ctx.createSession === 'function',
          toolCount: Array.isArray(ctx.tools) ? ctx.tools.length : 0,
        };
      },
    });
    return result || { available: false };
  } catch {
    return { available: false };
  }
}

/**
 * Read tools already registered in the page via navigator.modelContext.
 * Returns them in the same shape as MCP tools (name, description, inputSchema).
 */
export async function getPageTools(tabId) {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        const tools = navigator.modelContext?.tools;
        if (!Array.isArray(tools)) return [];
        return tools.map(t => ({
          name: t.name,
          description: t.description || '',
          inputSchema: t.parameters || t.inputSchema || { type: 'object', properties: {} },
          source: 'navigator.modelContext',
        }));
      },
    });
    return result || [];
  } catch {
    return [];
  }
}

/**
 * Register the extension's enabled debug tools INTO navigator.modelContext
 * so the page's own AI can discover and call them.
 *
 * Each tool handler posts a message to the extension service worker which
 * executes the tool and returns the result back via a BroadcastChannel.
 */
export async function registerDebugTools(tabId, toolDefinitions) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: (tools) => {
        if (!navigator.modelContext?.registerTool) return false;

        for (const tool of tools) {
          try {
            navigator.modelContext.registerTool({
              name: tool.name,
              description: tool.description,
              parameters: tool.input_schema || tool.inputSchema || { type: 'object', properties: {} },
              execute: async (args) => {
                // Bridge: page → extension via CustomEvent + BroadcastChannel
                return new Promise((resolve, reject) => {
                  const callId = `webmcp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
                  const channel = new BroadcastChannel('ai-debug-webmcp');

                  const timeout = setTimeout(() => {
                    channel.close();
                    reject(new Error(`Tool ${tool.name} timed out`));
                  }, 30000);

                  channel.onmessage = (e) => {
                    if (e.data.callId !== callId) return;
                    clearTimeout(timeout);
                    channel.close();
                    if (e.data.error) reject(new Error(e.data.error));
                    else resolve(e.data.result);
                  };

                  window.dispatchEvent(new CustomEvent('ai-debug-tool-call', {
                    detail: { callId, toolName: tool.name, args },
                  }));
                });
              },
            });
          } catch (e) {
            console.warn(`[AI Debug] Failed to register ${tool.name} in navigator.modelContext:`, e);
          }
        }
        return true;
      },
      args: [toolDefinitions],
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Set up the content-side listener that receives tool calls dispatched by
 * the page's AI via CustomEvent and routes them to the extension.
 * Results come back via BroadcastChannel.
 *
 * Call this once per inspected tab (from the panel, after tool registration).
 */
export async function setupToolCallBridge(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        if (window.__aiDebugBridgeActive) return;
        window.__aiDebugBridgeActive = true;

        window.addEventListener('ai-debug-tool-call', (e) => {
          // Forward to content script world via window.postMessage
          window.postMessage({
            source: 'ai-debug-webmcp',
            type: 'tool-call',
            callId: e.detail.callId,
            toolName: e.detail.toolName,
            args: e.detail.args,
          }, '*');
        });
      },
    });

    // Inject content-script-world side that receives window.postMessage
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: () => {
        if (window.__aiDebugBridgeContentActive) return;
        window.__aiDebugBridgeContentActive = true;

        window.addEventListener('message', (e) => {
          if (e.data?.source !== 'ai-debug-webmcp' || e.data?.type !== 'tool-call') return;
          chrome.runtime.sendMessage({
            type: 'webmcp_tool_call',
            callId: e.data.callId,
            toolName: e.data.toolName,
            args: e.data.args,
          });
        });

        // Listen for result from extension → broadcast back to MAIN world
        chrome.runtime.onMessage.addListener((msg) => {
          if (msg.type !== 'webmcp_tool_result') return;
          const channel = new BroadcastChannel('ai-debug-webmcp');
          channel.postMessage({ callId: msg.callId, result: msg.result, error: msg.error });
          channel.close();
        });
      },
    });

    return true;
  } catch {
    return false;
  }
}

/**
 * Use navigator.modelContext as the AI provider for chat.
 * Tries createSession() first (draft spec), falls back to prompt().
 *
 * @param {string} userMessage
 * @param {string} systemPrompt
 * @param {Function} onChunk - called with each text delta
 * @returns {Promise<string>} full response text
 */
export async function chatViaModelContext(tabId, userMessage, systemPrompt, onChunk) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: async (msg, sys) => {
      const ctx = navigator.modelContext;
      if (!ctx) throw new Error('navigator.modelContext not available');

      // Draft spec: createSession
      if (typeof ctx.createSession === 'function') {
        const session = await ctx.createSession({ systemPrompt: sys });
        if (typeof session.promptStreaming === 'function') {
          let fullText = '';
          const stream = session.promptStreaming(msg);
          for await (const chunk of stream) {
            // chunk may be cumulative or delta depending on impl
            fullText = chunk;
          }
          return { text: fullText, method: 'createSession+promptStreaming' };
        }
        const result = await session.prompt(msg);
        return { text: result, method: 'createSession+prompt' };
      }

      // Fallback: direct prompt
      if (typeof ctx.prompt === 'function') {
        const result = await ctx.prompt(msg);
        return { text: typeof result === 'string' ? result : JSON.stringify(result), method: 'prompt' };
      }

      throw new Error('navigator.modelContext has no prompt or createSession method');
    },
    args: [userMessage, systemPrompt],
  });

  onChunk?.({ type: 'text', text: result.text });
  return { text: result.text, toolCalls: [], stopReason: 'stop' };
}

/**
 * Call a tool registered in navigator.modelContext (by the page).
 */
export async function callPageTool(tabId, name, args) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: async (toolName, toolArgs) => {
      const tools = navigator.modelContext?.tools;
      if (!Array.isArray(tools)) throw new Error('No tools in navigator.modelContext');

      const tool = tools.find(t => t.name === toolName);
      if (!tool) throw new Error(`Tool not found: ${toolName}`);
      if (typeof tool.execute !== 'function') throw new Error(`Tool ${toolName} has no execute()`);

      return tool.execute(toolArgs);
    },
    args: [name, args],
  });
  return result;
}
