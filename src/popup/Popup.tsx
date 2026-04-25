import { useEffect, useState } from 'react';
import { getSettings } from '../lib/storage';
import { TOOL_GROUPS } from '../lib/tools-registry';
import type { Settings } from '../lib/types';

type ConnectionStatus = 'checking' | 'ok' | 'error';

export const Popup = () => {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>('checking');
  const [statusText, setStatusText] = useState('Checking…');
  const [activeTools, setActiveTools] = useState('–');
  const [devtoolsHint, setDevtoolsHint] = useState(false);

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
    </div>
  );
};
