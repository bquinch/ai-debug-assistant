import type {
  Settings,
  Message,
  ChatChunk,
  ChatResult,
  ValidationResult,
  ToolCall,
  ClaudeContentBlock,
} from './types';
import { MCPClient } from './mcp-client';

export class AIClient {
  constructor(private readonly settings: Settings) {}

  async validate(): Promise<ValidationResult> {
    const { provider } = this.settings;
    try {
      if (provider === 'claude') return this._validateClaude();
      if (provider === 'gemini') return this._validateGemini();
      if (provider === 'mcp') return this._validateMCP();
      if (provider === 'window-ai') return this._validateWindowAI();
      if (provider === 'navigator-modelcontext') {
        return { ok: true, note: 'navigator.modelContext status shown in panel sidebar.' };
      }
      return { ok: false, error: `Unknown provider: ${provider}` };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  async chat(
    messages: Message[],
    tools: unknown[],
    onChunk?: (chunk: ChatChunk) => void,
  ): Promise<ChatResult> {
    const { provider } = this.settings;
    if (provider === 'claude') return this._chatClaude(messages, tools, onChunk);
    if (provider === 'gemini') return this._chatGemini(messages, tools, onChunk);
    if (provider === 'mcp') return this._chatMCP();
    if (provider === 'window-ai') return this._chatWindowAI(messages, onChunk);
    throw new Error(`Unknown provider: ${provider}`);
  }

  // ─── Claude ────────────────────────────────────────────────────────────────

  private async _validateClaude(): Promise<ValidationResult> {
    const res = await fetch('https://api.anthropic.com/v1/models', {
      headers: this._claudeHeaders(),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: (body as { error?: { message?: string } }).error?.message || `HTTP ${res.status}` };
    }
    return { ok: true };
  }

  private _claudeHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'x-api-key': this.settings.claudeApiKey,
      'anthropic-version': '2023-06-01',
    };
  }

  private async _chatClaude(
    messages: Message[],
    tools: unknown[],
    onChunk?: (chunk: ChatChunk) => void,
  ): Promise<ChatResult> {
    const body: Record<string, unknown> = {
      model: this.settings.claudeModel || 'claude-opus-4-7',
      max_tokens: 8192,
      system: this.settings.systemPrompt,
      messages,
      stream: true,
    };
    if (tools && tools.length > 0) body.tools = tools;

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: this._claudeHeaders(),
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(
        (err as { error?: { message?: string } }).error?.message ||
          `Claude API error: HTTP ${res.status}`,
      );
    }

    return this._parseClaudeStream(res.body!, onChunk);
  }

  private async _parseClaudeStream(
    body: ReadableStream<Uint8Array>,
    onChunk?: (chunk: ChatChunk) => void,
  ): Promise<ChatResult> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    const toolCalls: ToolCall[] = [];
    let currentTool: { id: string; name: string; args: Record<string, unknown> } | null = null;
    let inputJson = '';
    let stopReason: string | null = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6).trim();
        if (data === '[DONE]' || !data) continue;

        let event: Record<string, unknown>;
        try { event = JSON.parse(data) as Record<string, unknown>; } catch { continue; }

        if (event.type === 'content_block_start') {
          const block = event.content_block as { type: string; id?: string; name?: string };
          if (block.type === 'tool_use') {
            currentTool = { id: block.id ?? '', name: block.name ?? '', args: {} };
            inputJson = '';
          }
        } else if (event.type === 'content_block_delta') {
          const delta = event.delta as { type: string; text?: string; partial_json?: string };
          if (delta.type === 'text_delta' && delta.text) {
            fullText += delta.text;
            onChunk?.({ type: 'text', text: delta.text });
          } else if (delta.type === 'input_json_delta' && delta.partial_json) {
            inputJson += delta.partial_json;
          }
        } else if (event.type === 'content_block_stop') {
          if (currentTool) {
            try { currentTool.args = JSON.parse(inputJson || '{}') as Record<string, unknown>; } catch { currentTool.args = {}; }
            toolCalls.push(currentTool);
            onChunk?.({ type: 'tool_call_ready', toolCall: currentTool });
            currentTool = null;
          }
        } else if (event.type === 'message_delta') {
          stopReason = (event.delta as { stop_reason?: string }).stop_reason ?? null;
        }
      }
    }

    return { text: fullText, toolCalls, stopReason };
  }

  // ─── Gemini ─────────────────────────────────────────────────────────────────

  private async _validateGemini(): Promise<ValidationResult> {
    const { geminiApiKey, geminiModel = 'gemini-2.0-flash' } = this.settings;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}?key=${geminiApiKey}`;
    const res = await fetch(url);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: (body as { error?: { message?: string } }).error?.message || `HTTP ${res.status}` };
    }
    return { ok: true };
  }

  private async _chatGemini(
    messages: Message[],
    tools: unknown[],
    onChunk?: (chunk: ChatChunk) => void,
  ): Promise<ChatResult> {
    const { geminiApiKey, geminiModel = 'gemini-2.0-flash', systemPrompt } = this.settings;

    const contents = messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: Array.isArray(m.content)
        ? m.content
        : [{ text: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }],
    }));

    const body: Record<string, unknown> = {
      contents,
      generationConfig: { maxOutputTokens: 8192 },
    };

    if (systemPrompt) {
      body.systemInstruction = { parts: [{ text: systemPrompt }] };
    }

    if (tools && tools.length > 0) body.tools = tools;

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:streamGenerateContent?alt=sse&key=${geminiApiKey}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(
        (err as { error?: { message?: string } }).error?.message ||
          `Gemini API error: HTTP ${res.status}`,
      );
    }

    return this._parseGeminiStream(res.body!, onChunk);
  }

  private async _parseGeminiStream(
    body: ReadableStream<Uint8Array>,
    onChunk?: (chunk: ChatChunk) => void,
  ): Promise<ChatResult> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    const toolCalls: ToolCall[] = [];

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6).trim();
        if (!data) continue;

        let event: Record<string, unknown>;
        try { event = JSON.parse(data) as Record<string, unknown>; } catch { continue; }

        const candidates = (event.candidates as Array<Record<string, unknown>>) || [];
        for (const candidate of candidates) {
          const content = candidate.content as { parts?: Array<Record<string, unknown>> } | undefined;
          const parts = content?.parts || [];
          for (const part of parts) {
            if (part.text && part.thought === true) {
              onChunk?.({ type: 'thought', text: part.text as string });
            } else if (part.text) {
              fullText += part.text as string;
              onChunk?.({ type: 'text', text: part.text as string });
            }
            if (part.functionCall) {
              const fc = part.functionCall as { name: string; args: Record<string, unknown> };
              const tc: ToolCall = {
                id: `gemini-${Date.now()}-${toolCalls.length}`,
                name: fc.name,
                args: fc.args || {},
              };
              toolCalls.push(tc);
              onChunk?.({ type: 'tool_call_ready', toolCall: tc });
            }
          }
        }
      }
    }

    return { text: fullText, toolCalls, stopReason: null };
  }

  // ─── MCP ──────────────────────────────────────────────────────────────────

  private async _validateMCP(): Promise<ValidationResult> {
    const client = new MCPClient(this.settings.mcpUrl, this.settings.mcpAuthToken);
    return client.validate();
  }

  private async _chatMCP(): Promise<ChatResult> {
    throw new Error(
      'MCP provider mode uses MCP server tools. Configure a Claude or Gemini API key and enable MCP as a tool source in settings.',
    );
  }

  // ─── window.ai ─────────────────────────────────────────────────────────────

  private async _validateWindowAI(): Promise<ValidationResult> {
    if (typeof window === 'undefined' || !(window as unknown as Record<string, unknown>).ai) {
      return { ok: false, error: 'window.ai is not available. Enable Chrome Experimental AI features in chrome://flags.' };
    }
    return { ok: true };
  }

  private async _chatWindowAI(
    messages: Message[],
    onChunk?: (chunk: ChatChunk) => void,
  ): Promise<ChatResult> {
    const ai = (window as unknown as Record<string, unknown>).ai as {
      languageModel?: {
        create: (opts: { systemPrompt: string }) => Promise<{
          promptStreaming: (prompt: string) => AsyncIterable<string>;
        }>;
      };
    };

    if (!ai?.languageModel) {
      throw new Error('window.ai.languageModel is not available.');
    }

    const session = await ai.languageModel.create({
      systemPrompt: this.settings.systemPrompt || '',
    });

    const lastUser = messages.filter((m) => m.role === 'user').pop();
    const prompt =
      typeof lastUser?.content === 'string'
        ? lastUser.content
        : JSON.stringify(lastUser?.content);

    const stream = session.promptStreaming(prompt);
    let fullText = '';
    for await (const chunk of stream) {
      fullText = chunk;
      const delta = chunk.slice(fullText.length - chunk.length);
      onChunk?.({ type: 'text', text: delta });
    }

    return { text: fullText, toolCalls: [], stopReason: 'stop' };
  }
}

export const buildClaudeToolResult = (
  toolCallId: string,
  result: unknown,
): ClaudeContentBlock => ({
  type: 'tool_result',
  tool_use_id: toolCallId,
  content: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
});

export const buildClaudeAssistantMessage = (
  text: string,
  toolCalls: ToolCall[],
): Message => {
  const content: ClaudeContentBlock[] = [];
  if (text) content.push({ type: 'text', text });
  for (const tc of toolCalls) {
    content.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.args });
  }
  return { role: 'assistant', content };
};

export const buildClaudeToolResultMessage = (
  toolResults: Array<{ id: string; name: string; result: unknown }>,
): Message => ({
  role: 'user',
  content: toolResults.map(({ id, result }) => buildClaudeToolResult(id, result)),
});

export const buildGeminiFunctionResponse = (
  toolResults: Array<{ id: string; name: string; result: unknown }>,
): Message => ({
  role: 'user',
  content: JSON.stringify(
    toolResults.map(({ name, result }) => ({
      functionResponse: { name, response: { output: result } },
    })),
  ),
});
