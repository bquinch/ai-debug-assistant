import { useState, useEffect } from 'react';
import { getSettings, saveSettings, clearSettings } from '../lib/storage';
import type { Provider, Settings as SettingsType } from '../lib/types';

type TestStatus = { text: string; ok: boolean | null };

const DEFAULT_SYSTEM_PROMPT =
  'You are an expert web developer and debugger. You have access to tools that let you inspect the current web page — its DOM, network traffic, console logs, performance metrics, and storage. Use these tools proactively to give accurate, specific answers. Always examine real data before drawing conclusions.';

export const Settings = () => {
  const [provider, setProvider] = useState<Provider>('claude');
  const [claudeApiKey, setClaudeApiKey] = useState('');
  const [claudeModel, setClaudeModel] = useState('claude-opus-4-7');
  const [geminiApiKey, setGeminiApiKey] = useState('');
  const [geminiModel, setGeminiModel] = useState('gemini-2.0-flash');
  const [mcpUrl, setMcpUrl] = useState('http://localhost:3000');
  const [mcpAuthToken, setMcpAuthToken] = useState('');
  const [systemPrompt, setSystemPrompt] = useState(DEFAULT_SYSTEM_PROMPT);
  const [testResults, setTestResults] = useState<Record<string, TestStatus>>({});
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    (async () => {
      const s = await getSettings();
      setProvider(s.provider);
      setClaudeApiKey(s.claudeApiKey);
      setClaudeModel(s.claudeModel);
      setGeminiApiKey(s.geminiApiKey);
      setGeminiModel(s.geminiModel);
      setMcpUrl(s.mcpUrl);
      setMcpAuthToken(s.mcpAuthToken);
      setSystemPrompt(s.systemPrompt);
    })();
  }, []);

  const buildSnapshot = (): SettingsType => ({
    provider,
    claudeApiKey: claudeApiKey.trim(),
    claudeModel,
    geminiApiKey: geminiApiKey.trim(),
    geminiModel,
    mcpUrl: mcpUrl.trim(),
    mcpAuthToken: mcpAuthToken.trim(),
    systemPrompt: systemPrompt.trim(),
    tools: { dom: true, network: true, console: true, performance: false, storage: false, cookies: false },
  });

  const testProvider = async (p: Provider) => {
    setTestResults((prev) => ({ ...prev, [p]: { text: 'Testing…', ok: null } }));
    const snap = { ...buildSnapshot(), provider: p };
    const res = await chrome.runtime.sendMessage({ type: 'validate_connection', settings: snap });
    setTestResults((prev) => ({
      ...prev,
      [p]: res.ok ? { text: '✓ Connected', ok: true } : { text: `✗ ${res.error}`, ok: false },
    }));
  };

  const save = async () => {
    const snap = buildSnapshot();
    const existing = await getSettings();
    await saveSettings({ ...snap, tools: existing.tools });
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  };

  const reset = async () => {
    if (!confirm('Reset all settings to defaults?')) return;
    await clearSettings();
    location.reload();
  };

  const TestResult = ({ p }: { p: string }) => {
    const r = testResults[p];
    if (!r) return null;
    return (
      <div className={`test-result ${r.ok === true ? 'ok' : r.ok === false ? 'error' : ''}`}>
        {r.text}
      </div>
    );
  };

  return (
    <div className="page">
      <h1>⚙️ AI Debug Assistant</h1>
      <p className="subtitle">
        Configure your AI provider and preferences. Keys are stored locally in Chrome storage and never synced.
      </p>

      <div className="section">
        <h2>AI Provider</h2>

        <div className="provider-tabs">
          {(['claude', 'gemini', 'window-ai', 'navigator-modelcontext'] as Provider[]).map(
            (p) => (
              <button
                key={p}
                className={`provider-tab ${provider === p ? 'active' : ''}`}
                onClick={() => setProvider(p)}
              >
                {p === 'claude'
                  ? 'Claude (Anthropic)'
                  : p === 'gemini'
                    ? 'Gemini (Google)'
                    : p === 'window-ai'
                      ? 'window.ai (Chrome)'
                      : 'navigator.modelContext'}
              </button>
            ),
          )}
        </div>

        {provider === 'claude' && (
          <div>
            <div className="field">
              <label>API Key</label>
              <div className="input-row">
                <input
                  type="password"
                  value={claudeApiKey}
                  onChange={(e) => setClaudeApiKey(e.target.value)}
                  placeholder="sk-ant-api03-…"
                  autoComplete="off"
                />
                <button className="btn-test" onClick={() => testProvider('claude')}>Test</button>
              </div>
              <div className="hint">Get your key at <strong>console.anthropic.com</strong></div>
              <TestResult p="claude" />
            </div>
            <div className="field">
              <label>Model</label>
              <select value={claudeModel} onChange={(e) => setClaudeModel(e.target.value)}>
                <option value="claude-opus-4-7">claude-opus-4-7 (most capable)</option>
                <option value="claude-sonnet-4-6">claude-sonnet-4-6 (balanced)</option>
                <option value="claude-haiku-4-5-20251001">claude-haiku-4-5 (fast)</option>
              </select>
            </div>
          </div>
        )}

        {provider === 'gemini' && (
          <div>
            <div className="field">
              <label>API Key</label>
              <div className="input-row">
                <input
                  type="password"
                  value={geminiApiKey}
                  onChange={(e) => setGeminiApiKey(e.target.value)}
                  placeholder="AIza…"
                  autoComplete="off"
                />
                <button className="btn-test" onClick={() => testProvider('gemini')}>Test</button>
              </div>
              <div className="hint">Get your key at <strong>aistudio.google.com</strong></div>
              <TestResult p="gemini" />
            </div>
            <div className="field">
              <label>Model</label>
              <select value={geminiModel} onChange={(e) => setGeminiModel(e.target.value)}>
                <option value="gemini-2.5-pro">gemini-2.5-pro (most capable)</option>
                <option value="gemini-2.5-flash">gemini-2.5-flash (balanced)</option>
                <option value="gemini-2.0-flash">gemini-2.0-flash (fast)</option>
              </select>
            </div>
          </div>
        )}

        {provider === 'navigator-modelcontext' && (
          <div className="mcp-info">
            <strong>navigator.modelContext (WebMCP)</strong>
            <br />
            Uses the browser&apos;s Model Context Protocol API directly — no external API key needed.
            <br />
            <br />
            Status is shown live in the DevTools panel sidebar under{' '}
            <em>navigator.modelContext</em>.
            <br />
            <br />
            This API is <strong>experimental</strong>. Check <code>chrome://flags</code> for WebMCP /
            Model Context flags.
          </div>
        )}

        {provider === 'window-ai' && (
          <div className="mcp-info">
            <strong>Chrome built-in AI (window.ai / Prompt API)</strong>
            <br />
            Uses Gemini Nano running locally in Chrome. No API key needed.
            <br />
            <br />
            Requirements:
            <br />
            • Chrome 127+ (Dev or Canary channel)
            <br />
            • Enable <code>chrome://flags/#prompt-api-for-gemini-nano</code>
            <br />
            • Enable <code>chrome://flags/#optimization-guide-on-device-model</code>
            <br />
            <br />
            Note: window.ai does not support tool calls, so debug tools will be disabled in this mode.
            <br />
            <br />
            <button className="btn-test" onClick={() => testProvider('window-ai')}>
              Test availability
            </button>
            <TestResult p="window-ai" />
          </div>
        )}
      </div>

      <div className="section">
        <h2>MCP Server (Tool Source)</h2>
        <div className="mcp-info" style={{ marginBottom: 12 }}>
          The MCP server provides <strong>tools</strong> (bash, file access, etc.) — it is not a
          language model. Chat still requires a Claude or Gemini API key configured above.
          <br /><br />
          <strong>Start Claude Code as an MCP server:</strong>
          <br />
          <code>npx supergateway --port 3000 --outputTransport streamableHttp --stdio &quot;claude mcp serve&quot;</code>
        </div>
        <div className="field">
          <label>Server URL</label>
          <div className="input-row">
            <input
              type="url"
              value={mcpUrl}
              onChange={(e) => setMcpUrl(e.target.value)}
              placeholder="http://localhost:3000"
            />
            <button className="btn-test" onClick={() => testProvider('mcp')}>Test</button>
          </div>
          <TestResult p="mcp" />
        </div>
        <div className="field">
          <label>Auth Token (optional)</label>
          <input
            type="password"
            value={mcpAuthToken}
            onChange={(e) => setMcpAuthToken(e.target.value)}
            placeholder="Bearer token if required"
            autoComplete="off"
          />
        </div>
        <div className="field">
          <label>Claude API Key (for chat)</label>
          <div className="input-row">
            <input
              type="password"
              value={claudeApiKey}
              onChange={(e) => setClaudeApiKey(e.target.value)}
              placeholder="sk-ant-api03-…"
              autoComplete="off"
            />
            <button className="btn-test" onClick={() => testProvider('claude')}>Test</button>
          </div>
          <div className="hint">Same key as the Claude tab — configure either place.</div>
          <TestResult p="claude" />
        </div>
        <div className="field">
          <label>Model</label>
          <select value={claudeModel} onChange={(e) => setClaudeModel(e.target.value)}>
            <option value="claude-opus-4-7">claude-opus-4-7 (most capable)</option>
            <option value="claude-sonnet-4-6">claude-sonnet-4-6 (balanced)</option>
            <option value="claude-haiku-4-5-20251001">claude-haiku-4-5 (fast)</option>
          </select>
        </div>
      </div>

      <div className="section">
        <h2>System Prompt</h2>
        <div className="field">
          <textarea
            rows={4}
            value={systemPrompt}
            onChange={(e) => setSystemPrompt(e.target.value)}
          />
          <div className="hint">Customize how the AI assistant behaves.</div>
        </div>
      </div>

      <div className="actions">
        <button className="btn-save" onClick={save}>Save Settings</button>
        <button className="btn-reset" onClick={reset}>Reset to defaults</button>
        <span className={`save-msg ${saved ? 'show' : ''}`}>✓ Saved</span>
      </div>
    </div>
  );
};
