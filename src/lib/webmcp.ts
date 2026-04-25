import type { MCPTool, WebMCPInfo, ToolDefinition } from './types';

export const detectWebMCP = async (tabId: number): Promise<WebMCPInfo> => {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        if (!('modelContext' in navigator)) return { available: false };
        const ctx = navigator.modelContext as Record<string, unknown>;
        return {
          available: true,
          hasTools: typeof ctx.tools !== 'undefined',
          hasRegisterTool: typeof ctx.registerTool === 'function',
          hasPrompt:
            typeof ctx.prompt === 'function' ||
            typeof ctx.createSession === 'function',
          toolCount: Array.isArray(ctx.tools) ? (ctx.tools as unknown[]).length : 0,
        };
      },
    });
    return (result as WebMCPInfo) || { available: false };
  } catch {
    return { available: false };
  }
};

export const getPageTools = async (tabId: number): Promise<MCPTool[]> => {
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        const ctx = (navigator as unknown as { modelContext?: Record<string, unknown> }).modelContext;
        const tools = ctx?.tools;
        if (!Array.isArray(tools)) return [];
        return (tools as Array<Record<string, unknown>>).map((t) => ({
          name: t.name as string,
          description: (t.description as string) || '',
          inputSchema: (t.parameters ?? t.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
          source: 'navigator.modelContext',
        }));
      },
    });
    return (result as MCPTool[]) || [];
  } catch {
    return [];
  }
};

export const registerDebugTools = async (
  tabId: number,
  toolDefinitions: ToolDefinition[],
): Promise<boolean> => {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: (tools: ToolDefinition[]) => {
        const ctx = (navigator as unknown as { modelContext?: Record<string, unknown> }).modelContext;
        if (typeof ctx?.registerTool !== 'function') return false;

        for (const tool of tools) {
          try {
            (ctx.registerTool as (opts: unknown) => void)({
              name: tool.name,
              description: tool.description,
              parameters: tool.inputSchema,
              execute: async (args: Record<string, unknown>) => {
                return new Promise((resolve, reject) => {
                  const callId = `webmcp-${Date.now()}-${Math.random().toString(36).slice(2)}`;
                  const channel = new BroadcastChannel('ai-debug-webmcp');

                  const timeout = setTimeout(() => {
                    channel.close();
                    reject(new Error(`Tool ${tool.name} timed out`));
                  }, 30000);

                  channel.onmessage = (e: MessageEvent<{ callId: string; result?: unknown; error?: string }>) => {
                    if (e.data.callId !== callId) return;
                    clearTimeout(timeout);
                    channel.close();
                    if (e.data.error) reject(new Error(e.data.error));
                    else resolve(e.data.result);
                  };

                  window.dispatchEvent(
                    new CustomEvent('ai-debug-tool-call', {
                      detail: { callId, toolName: tool.name, args },
                    }),
                  );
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
};

export const setupToolCallBridge = async (tabId: number): Promise<boolean> => {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: () => {
        const w = window as unknown as Record<string, unknown>;
        if (w.__aiDebugBridgeActive) return;
        w.__aiDebugBridgeActive = true;

        window.addEventListener('ai-debug-tool-call', (e: Event) => {
          const detail = (e as CustomEvent<{ callId: string; toolName: string; args: Record<string, unknown> }>).detail;
          window.postMessage(
            {
              source: 'ai-debug-webmcp',
              type: 'tool-call',
              callId: detail.callId,
              toolName: detail.toolName,
              args: detail.args,
            },
            '*',
          );
        });
      },
    });

    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'ISOLATED',
      func: () => {
        const w = window as unknown as Record<string, unknown>;
        if (w.__aiDebugBridgeContentActive) return;
        w.__aiDebugBridgeContentActive = true;

        window.addEventListener('message', (e: MessageEvent) => {
          if (
            e.data?.source !== 'ai-debug-webmcp' ||
            e.data?.type !== 'tool-call'
          )
            return;
          chrome.runtime.sendMessage({
            type: 'webmcp_tool_call',
            callId: e.data.callId,
            toolName: e.data.toolName,
            args: e.data.args,
          });
        });

        chrome.runtime.onMessage.addListener(
          (msg: { type: string; callId: string; result?: unknown; error?: string }) => {
            if (msg.type !== 'webmcp_tool_result') return;
            const channel = new BroadcastChannel('ai-debug-webmcp');
            channel.postMessage({ callId: msg.callId, result: msg.result, error: msg.error });
            channel.close();
          },
        );
      },
    });

    return true;
  } catch {
    return false;
  }
};

export const chatViaModelContext = async (
  tabId: number,
  userMessage: string,
  systemPrompt: string,
  onChunk: (chunk: { type: 'text'; text: string }) => void,
): Promise<{ text: string; toolCalls: never[]; stopReason: 'stop' }> => {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: async (msg: string, sys: string) => {
      const ctx = (navigator as unknown as { modelContext?: Record<string, unknown> }).modelContext;
      if (!ctx) throw new Error('navigator.modelContext not available');

      if (typeof ctx.createSession === 'function') {
        const session = await (ctx.createSession as (opts: { systemPrompt: string }) => Promise<Record<string, unknown>>)({ systemPrompt: sys });
        if (typeof session.promptStreaming === 'function') {
          let fullText = '';
          const stream = (session.promptStreaming as (msg: string) => AsyncIterable<string>)(msg);
          for await (const chunk of stream) {
            fullText = chunk;
          }
          return { text: fullText, method: 'createSession+promptStreaming' };
        }
        const res = await (session.prompt as (msg: string) => Promise<string>)(msg);
        return { text: res, method: 'createSession+prompt' };
      }

      if (typeof ctx.prompt === 'function') {
        const res = await (ctx.prompt as (msg: string) => Promise<unknown>)(msg);
        return {
          text: typeof res === 'string' ? res : JSON.stringify(res),
          method: 'prompt',
        };
      }

      throw new Error('navigator.modelContext has no prompt or createSession method');
    },
    args: [userMessage, systemPrompt],
  });

  const { text } = result as { text: string };
  onChunk({ type: 'text', text });
  return { text, toolCalls: [], stopReason: 'stop' };
};

export const callPageTool = async (
  tabId: number,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> => {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: async (toolName: string, toolArgs: Record<string, unknown>) => {
      const ctx = (navigator as unknown as { modelContext?: Record<string, unknown> }).modelContext;
      const tools = ctx?.tools;
      if (!Array.isArray(tools)) throw new Error('No tools in navigator.modelContext');

      const tool = (tools as Array<Record<string, unknown>>).find((t) => t.name === toolName);
      if (!tool) throw new Error(`Tool not found: ${toolName}`);
      if (typeof tool.execute !== 'function')
        throw new Error(`Tool ${toolName} has no execute()`);

      return (tool.execute as (args: Record<string, unknown>) => Promise<unknown>)(toolArgs);
    },
    args: [name, args],
  });
  return result;
};
