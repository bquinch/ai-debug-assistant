/**
 * MCP (Model Context Protocol) client over HTTP/SSE transport.
 *
 * Connects to a local or remote MCP server (e.g. Claude Code with MCP HTTP mode).
 * Implements JSON-RPC 2.0 as defined by the MCP spec.
 *
 * To expose Claude Code as an MCP server, run:
 *   npx supergateway --port 3000 --outputTransport streamableHttp --stdio "claude mcp serve"
 */

export class MCPClient {
  constructor(baseUrl, authToken = '') {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.authToken = authToken;
    this.requestId = 0;
    this.sessionId = null;
  }

  get headers() {
    const h = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
    };
    if (this.authToken) h['Authorization'] = `Bearer ${this.authToken}`;
    if (this.sessionId) h['Mcp-Session-Id'] = this.sessionId;
    return h;
  }

  async rpc(method, params = {}) {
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

    const json = await res.json();
    if (json.error) throw new Error(`MCP error ${json.error.code}: ${json.error.message}`);
    return json.result;
  }

  async initialize() {
    return this.rpc('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {}, sampling: {} },
      clientInfo: { name: 'AI Debug Assistant', version: '1.0.0' },
    });
  }

  async listTools() {
    const result = await this.rpc('tools/list');
    return result.tools || [];
  }

  async callTool(name, args) {
    const result = await this.rpc('tools/call', { name, arguments: args });
    return result;
  }

  async validate() {
    try {
      await this.initialize();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  /**
   * Convert MCP tool list to Claude API format.
   */
  static toClaudeTools(mcpTools) {
    return mcpTools.map(t => ({
      name: t.name,
      description: t.description || '',
      input_schema: t.inputSchema || { type: 'object', properties: {} },
    }));
  }

  /**
   * Convert MCP tool list to Gemini API format.
   */
  static toGeminiTools(mcpTools) {
    return [{
      functionDeclarations: mcpTools.map(t => ({
        name: t.name,
        description: t.description || '',
        parameters: t.inputSchema || { type: 'object', properties: {} },
      })),
    }];
  }
}
