/**
 * Unified AI client that abstracts over Claude, Gemini, and MCP providers.
 * All streaming goes through the `onChunk` callback.
 *
 * Usage:
 *   const client = new AIClient(settings);
 *   const result = await client.chat(messages, tools, onChunk);
 *   // result = { text, toolCalls: [{ id, name, args }], stopReason }
 */

import { MCPClient } from './mcp-client.js';

export class AIClient {
  constructor(settings) {
    this.settings = settings;
  }

  async validate() {
    const { provider } = this.settings;
    try {
      if (provider === 'claude') return await this._validateClaude();
      if (provider === 'gemini') return await this._validateGemini();
      if (provider === 'mcp') return await this._validateMCP();
      if (provider === 'window-ai') return await this._validateWindowAI();
      if (provider === 'navigator-modelcontext') {
        // Validated in the panel (page context required); report as OK from SW side.
        return { ok: true, note: 'navigator.modelContext status shown in panel sidebar.' };
      }
      return { ok: false, error: `Unknown provider: ${provider}` };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  async chat(messages, tools, onChunk) {
    const { provider } = this.settings;
    if (provider === 'claude') return this._chatClaude(messages, tools, onChunk);
    if (provider === 'gemini') return this._chatGemini(messages, tools, onChunk);
    if (provider === 'mcp') return this._chatMCP(messages, tools, onChunk);
    if (provider === 'window-ai') return this._chatWindowAI(messages, tools, onChunk);
    throw new Error(`Unknown provider: ${provider}`);
  }

  // ─── Claude ────────────────────────────────────────────────────────────────

  async _validateClaude() {
    const res = await fetch('https://api.anthropic.com/v1/models', {
      headers: this._claudeHeaders(),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: body.error?.message || `HTTP ${res.status}` };
    }
    return { ok: true };
  }

  _claudeHeaders() {
    return {
      'Content-Type': 'application/json',
      'x-api-key': this.settings.claudeApiKey,
      'anthropic-version': '2023-06-01',
    };
  }

  async _chatClaude(messages, tools, onChunk) {
    const body = {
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
      throw new Error(err.error?.message || `Claude API error: HTTP ${res.status}`);
    }

    return this._parseClaudeStream(res.body, onChunk);
  }

  async _parseClaudeStream(body, onChunk) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    const toolCalls = [];
    let currentTool = null;
    let inputJson = '';
    let stopReason = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop(); // keep incomplete last line

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6).trim();
        if (data === '[DONE]' || !data) continue;

        let event;
        try { event = JSON.parse(data); } catch { continue; }

        if (event.type === 'content_block_start') {
          const block = event.content_block;
          if (block.type === 'tool_use') {
            currentTool = { id: block.id, name: block.name, args: {} };
            inputJson = '';
          }
        } else if (event.type === 'content_block_delta') {
          if (event.delta.type === 'text_delta') {
            fullText += event.delta.text;
            onChunk?.({ type: 'text', text: event.delta.text });
          } else if (event.delta.type === 'input_json_delta') {
            inputJson += event.delta.partial_json;
          }
        } else if (event.type === 'content_block_stop') {
          if (currentTool) {
            try { currentTool.args = JSON.parse(inputJson || '{}'); } catch { currentTool.args = {}; }
            toolCalls.push(currentTool);
            onChunk?.({ type: 'tool_call_ready', toolCall: currentTool });
            currentTool = null;
          }
        } else if (event.type === 'message_delta') {
          stopReason = event.delta?.stop_reason;
        }
      }
    }

    return { text: fullText, toolCalls, stopReason };
  }

  // ─── Gemini ─────────────────────────────────────────────────────────────────

  async _validateGemini() {
    const { geminiApiKey, geminiModel = 'gemini-2.0-flash' } = this.settings;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}?key=${geminiApiKey}`;
    const res = await fetch(url);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: body.error?.message || `HTTP ${res.status}` };
    }
    return { ok: true };
  }

  async _chatGemini(messages, tools, onChunk) {
    const { geminiApiKey, geminiModel = 'gemini-2.0-flash', systemPrompt } = this.settings;

    const contents = messages.map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: Array.isArray(m.content)
        ? m.content
        : [{ text: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }],
    }));

    const body = {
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
      throw new Error(err.error?.message || `Gemini API error: HTTP ${res.status}`);
    }

    return this._parseGeminiStream(res.body, onChunk);
  }

  async _parseGeminiStream(body, onChunk) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    const toolCalls = [];

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        const data = line.slice(6).trim();
        if (!data) continue;

        let event;
        try { event = JSON.parse(data); } catch { continue; }

        const candidates = event.candidates || [];
        for (const candidate of candidates) {
          const parts = candidate.content?.parts || [];
          for (const part of parts) {
            if (part.text) {
              fullText += part.text;
              onChunk?.({ type: 'text', text: part.text });
            }
            if (part.functionCall) {
              const tc = {
                id: `gemini-${Date.now()}-${toolCalls.length}`,
                name: part.functionCall.name,
                args: part.functionCall.args || {},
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

  // ─── MCP (routes through local MCP server) ──────────────────────────────────

  async _validateMCP() {
    const client = new MCPClient(this.settings.mcpUrl, this.settings.mcpAuthToken);
    return client.validate();
  }

  async _chatMCP(messages, tools, onChunk) {
    // MCP servers don't do chat themselves — we use the MCP server's tools
    // but route the actual LLM through Claude or Gemini with those tools added.
    // This mode is for when you want to USE an MCP server's tools but still
    // need a model. Typically the user configures a separate model for this.
    throw new Error(
      'MCP provider mode uses MCP server tools. Configure a Claude or Gemini API key and enable MCP as a tool source in settings.'
    );
  }

  // ─── window.ai (Chrome built-in, experimental) ─────────────────────────────

  async _validateWindowAI() {
    if (typeof window === 'undefined' || !window.ai) {
      return { ok: false, error: 'window.ai is not available. Enable Chrome Experimental AI features in chrome://flags.' };
    }
    return { ok: true };
  }

  async _chatWindowAI(messages, tools, onChunk) {
    if (!window.ai?.languageModel) {
      throw new Error('window.ai.languageModel is not available.');
    }

    const session = await window.ai.languageModel.create({
      systemPrompt: this.settings.systemPrompt || '',
    });

    const lastUser = messages.filter(m => m.role === 'user').pop();
    const prompt = typeof lastUser?.content === 'string'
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

/**
 * Build Claude-format tool result content for a completed tool call.
 */
export function buildClaudeToolResult(toolCallId, result) {
  return {
    type: 'tool_result',
    tool_use_id: toolCallId,
    content: typeof result === 'string' ? result : JSON.stringify(result, null, 2),
  };
}

/**
 * Build the assistant message content block that includes tool calls (Claude format).
 */
export function buildClaudeAssistantMessage(text, toolCalls) {
  const content = [];
  if (text) content.push({ type: 'text', text });
  for (const tc of toolCalls) {
    content.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.args });
  }
  return { role: 'assistant', content };
}

/**
 * Build the user message that contains tool results (Claude format).
 */
export function buildClaudeToolResultMessage(toolResults) {
  return {
    role: 'user',
    content: toolResults.map(({ id, result }) => buildClaudeToolResult(id, result)),
  };
}

/**
 * Build Gemini function response message.
 */
export function buildGeminiFunctionResponse(toolResults) {
  return {
    role: 'user',
    parts: toolResults.map(({ name, result }) => ({
      functionResponse: { name, response: { output: result } },
    })),
  };
}
