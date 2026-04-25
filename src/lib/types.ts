export type Provider =
  | 'claude'
  | 'gemini'
  | 'mcp'
  | 'window-ai'
  | 'navigator-modelcontext';

export type ToolGroupKey =
  | 'dom'
  | 'network'
  | 'console'
  | 'performance'
  | 'storage'
  | 'cookies';

export type Settings = {
  provider: Provider;
  claudeApiKey: string;
  claudeModel: string;
  geminiApiKey: string;
  geminiModel: string;
  mcpUrl: string;
  mcpAuthToken: string;
  tools: Record<ToolGroupKey, boolean>;
  systemPrompt: string;
};

export type ClaudeTextBlock = { type: 'text'; text: string };
export type ClaudeToolUseBlock = {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
};
export type ClaudeToolResultBlock = {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
};
export type ClaudeContentBlock =
  | ClaudeTextBlock
  | ClaudeToolUseBlock
  | ClaudeToolResultBlock;

export type Message = {
  role: 'user' | 'assistant';
  content: string | ClaudeContentBlock[];
};

export type GeminiPart =
  | { text: string }
  | { functionCall: { name: string; args: Record<string, unknown> } }
  | { functionResponse: { name: string; response: { output: unknown } } };

export type GeminiMessage = {
  role: 'user' | 'model';
  parts: GeminiPart[];
};

export type NetworkEntry = {
  url: string;
  method: string;
  status: number;
  statusText: string;
  type: string;
  duration?: string;
  size?: number;
  requestHeaders?: Array<{ name: string; value: string }>;
  responseHeaders?: Array<{ name: string; value: string }>;
};

export type ConsoleEntry = {
  level: string;
  message: string;
  timestamp: number;
};

export type MCPTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  source?: string;
};

export type ToolCall = {
  id: string;
  name: string;
  args: Record<string, unknown>;
};

export type ChatChunk =
  | { type: 'text'; text: string }
  | { type: 'thought'; text: string }
  | { type: 'tool_call_ready'; toolCall: ToolCall };

export type ChatResult = {
  text: string;
  toolCalls: ToolCall[];
  stopReason: string | null;
};

export type ValidationResult = {
  ok: boolean;
  error?: string;
  note?: string;
};

export type WebMCPInfo = {
  available: boolean;
  hasTools?: boolean;
  hasRegisterTool?: boolean;
  hasPrompt?: boolean;
  toolCount?: number;
};

export type WebMCPState = {
  available: boolean;
  pageTools: MCPTool[];
  registered: boolean;
  hasModel: boolean;
};

export type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type CustomTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  code: string;
};

export type ToolGroup = {
  label: string;
  description: string;
  icon: string;
  tools: ToolDefinition[];
};
