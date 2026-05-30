import { useEffect, useState } from 'react';
import { getSettings } from '../lib/storage';
import { TOOL_GROUPS } from '../lib/tools-registry';
import { detectWebMCP, getPageTools } from '../lib/webmcp';
import type { Settings, MCPTool } from '../lib/types';

type ConnectionStatus = 'checking' | 'ok' | 'error';

type WebMCPPopupState =
  | { status: 'checking' }
  | { status: 'unavailable' }
  | { status: 'available'; tools: MCPTool[]; hasModel: boolean };

export const Popup = () => {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>('checking');
  const [statusText, setStatusText] = useState('Checking…');
  const [activeTools, setActiveTools] = useState('–');
  const [devtoolsHint, setDevtoolsHint] = useState(false);
  const [webmcp, setWebmcp] = useState<WebMCPPopupState>({ status: 'checking' });

  useEffect(() => {
    (async () => {
      const s = await getSettings();
      setSettings(s);

      const active =
        Object.entries(s.tools || {})
          .filter(([, v]) => v)
          .map(([k]) => TOOL_GROUPS[k as keyof typeof TOOL_GROUPS]?.label || k)
          .join(', ') || 'None';
      setActiveTools(active);

      const res = await chrome.runtime.sendMessage({ type: 'validate_connection', settings: s });
      if (res.ok) {
        setStatus('ok');
        setStatusText('Connected');
      } else {
        setStatus('error');
        setStatusText(res.error || 'Not connected');
      }
    })();
  }, []);

  // Detect navigator.modelContext (WebMCP) tools on the current tab.
  useEffect(() => {
    (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) {
        setWebmcp({ status: 'unavailable' });
        return;
      }
      const info = await detectWebMCP(tab.id);
      if (!info.available) {
        setWebmcp({ status: 'unavailable' });
        return;
      }
      const tools = await getPageTools(tab.id);
      setWebmcp({ status: 'available', tools, hasModel: info.hasPrompt ?? false });
    })();
  }, []);

  const openPanel = () => {
    setDevtoolsHint(true);
  };

  const openSidePanel = async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) await chrome.sidePanel.open({ tabId: tab.id });
    window.close();
  };

  const openSettings = () => {
    chrome.runtime.openOptionsPage();
  };

  const modelLabel =
    settings?.provider === 'claude'
      ? settings.claudeModel
      : settings?.provider === 'gemini'
        ? settings.geminiModel
        : settings?.provider === 'mcp'
          ? settings.mcpUrl
          : '–';

  return (
    <div id="popup">
      <header>
        <img src="../icons/icon32.png" alt="" width="20" height="20" />
        <span className="title">AI Debug Assistant</span>
      </header>

      <div className="status-row">
        <span className={`dot ${status === 'checking' ? '' : status}`} />
        <span>{statusText}</span>
      </div>

      <div className="actions">
        <button id="btn-open-panel" onClick={openPanel}>Open in DevTools</button>
        <button id="btn-side-panel" onClick={openSidePanel}>Open Side Panel</button>
        <button id="btn-settings" onClick={openSettings}>Settings ⚙️</button>
      </div>

      {devtoolsHint && (
        <div className="devtools-hint">
          Chrome doesn't allow extensions to open DevTools programmatically.
          <br /><br />
          Press <kbd>F12</kbd> (or <kbd>⌘⌥I</kbd> on Mac) to open DevTools, then click the <strong>AI Debug</strong> tab in the panel row.
        </div>
      )}

      <div className="info">
        <div className="info-row">
          <span className="label">Provider</span>
          <span>{settings?.provider || '–'}</span>
        </div>
        <div className="info-row">
          <span className="label">Model</span>
          <span>{modelLabel}</span>
        </div>
        <div className="info-row">
          <span className="label">Active tools</span>
          <span>{activeTools}</span>
        </div>
      </div>

      <div className="webmcp">
        <div className="webmcp-head">
          <span className="label">WebMCP (this tab)</span>
          <span className={`webmcp-badge ${webmcp.status}`}>
            {webmcp.status === 'checking'
              ? 'Detecting…'
              : webmcp.status === 'unavailable'
                ? 'Not available'
                : `${webmcp.tools.length} tool${webmcp.tools.length !== 1 ? 's' : ''}${
                    webmcp.hasModel ? ' · model API' : ''
                  }`}
          </span>
        </div>
        {webmcp.status === 'available' && webmcp.tools.length > 0 && (
          <ul className="webmcp-tools">
            {webmcp.tools.map((t) => (
              <li key={t.name} title={t.description}>{t.name}</li>
            ))}
          </ul>
        )}
        {webmcp.status === 'available' && webmcp.tools.length === 0 && (
          <div className="webmcp-empty">
            <code>navigator.modelContext</code> present, no tools registered.
          </div>
        )}
      </div>
    </div>
  );
};
