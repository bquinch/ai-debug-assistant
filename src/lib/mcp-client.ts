import type { MCPTool, ValidationResult } from './types';

// Gemini's function declaration schema only accepts a subset of JSON Schema.
// Strip fields it rejects so requests don't fail.
const GEMINI_UNSUPPORTED = new Set([
  '$schema', '$defs', '$ref', '$id',
  'additionalProperties', 'propertyNames',
  'exclusiveMinimum', 'exclusiveMaximum',
  'if', 'then', 'else', 'not',
  'allOf', 'anyOf', 'oneOf',
  'const', 'contentEncoding', 'contentMediaType',
  'unevaluatedProperties', 'unevaluatedItems',
  'default',
]);

export const sanitizeSchemaForGemini = (node: unknown): unknown => {
  if (Array.isArray(node)) return node.map(sanitizeSchemaForGemini);
  if (node === null || typeof node !== 'object') return node;
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (!GEMINI_UNSUPPORTED.has(k)) result[k] = sanitizeSchemaForGemini(v);
  }
  return result;
};

type RpcResult = {
  tools?: MCPTool[];
  [key: string]: unknown;
};

export class MCPClient {
  private readonly baseUrl: string;
  private readonly authToken: string;
  private requestId = 0;
  private sessionId: string | null = null;

  constructor(baseUrl: string, authToken = '') {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.authToken = authToken;
  }

  private get headers(): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
    };
    if (this.authToken) h['Authorization'] = `Bearer ${this.authToken}`;
    if (this.sessionId) h['Mcp-Session-Id'] = this.sessionId;
    return h;
  }

  async rpc(method: string, params: Record<string, unknown> = {}): Promise<RpcResult> {
    const id = ++this.requestId;
    const body = { jsonrpc: '2.0', id, method, params };

    const res = await fetch(`${this.baseUrl}/mcp`, {
      method: 'POST',
      headers: this.headers,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`MCP HTTP ${res.status}: ${text}`);
    }

    const sessionId = res.headers.get('Mcp-Session-Id');
    if (sessionId) this.sessionId = sessionId;

    const contentType = res.headers.get('Content-Type') ?? '';
    let json: { error?: { code: number; message: string }; result?: RpcResult };

    if (contentType.includes('text/event-stream')) {
      // SSE: read the stream and extract the first data line
      const text = await res.text();
      const dataLine = text.split('\n').find((l) => l.startsWith('data:'));
      if (!dataLine) throw new Error('MCP SSE response contained no data');
      json = JSON.parse(dataLine.slice('data:'.length).trim());
    } else {
      json = await res.json();
    }

    if (json.error) throw new Error(`MCP error ${json.error.code}: ${json.error.message}`);
    return json.result as RpcResult;
  }

  async initialize(): Promise<RpcResult> {
    return this.rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {}, sampling: {} },
      clientInfo: { name: 'AI Debug Assistant', version: '1.0.0' },
    });
  }

  async listTools(): Promise<MCPTool[]> {
    const result = await this.rpc('tools/list');
    return (result.tools as MCPTool[]) || [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    return this.rpc('tools/call', { name, arguments: args });
  }

  async validate(): Promise<ValidationResult> {
    try {
      await this.initialize();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  static toClaudeTools(mcpTools: MCPTool[]) {
    return mcpTools.map((t) => ({
      name: t.name,
      description: t.description || '',
      input_schema: t.inputSchema || { type: 'object', properties: {} },
    }));
  }

  static toGeminiTools(mcpTools: MCPTool[]) {
    return [
      {
        functionDeclarations: mcpTools.map((t) => ({
          name: t.name,
          description: t.description || '',
          parameters: MCPClient.sanitizeSchemaForGemini(
            t.inputSchema || { type: 'object', properties: {} },
          ),
        })),
      },
    ];
  }

  static sanitizeSchemaForGemini(schema: unknown): unknown {
    return sanitizeSchemaForGemini(schema);
  }
}
