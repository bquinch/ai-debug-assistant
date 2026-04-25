import { getSettings } from '../lib/storage.js';
import { TOOL_GROUPS } from '../lib/tools-registry.js';

async function init() {
  const settings = await getSettings();

  // Provider info
  document.getElementById('info-provider').textContent = settings.provider || '–';
  document.getElementById('info-model').textContent =
    settings.provider === 'claude' ? settings.claudeModel :
    settings.provider === 'gemini' ? settings.geminiModel :
    settings.provider === 'mcp' ? settings.mcpUrl :
    '–';

  const active = Object.entries(settings.tools || {})
    .filter(([, v]) => v)
    .map(([k]) => TOOL_GROUPS[k]?.label || k)
    .join(', ') || 'None';
  document.getElementById('info-tools').textContent = active;

  // Quick connection check
  const dot = document.getElementById('status-dot');
  const statusText = document.getElementById('status-text');
  const res = await chrome.runtime.sendMessage({ type: 'validate_connection', settings });
  dot.className = `dot ${res.ok ? 'ok' : 'error'}`;
  statusText.textContent = res.ok ? 'Connected' : (res.error || 'Not connected');

  // Buttons
  document.getElementById('btn-settings').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  document.getElementById('btn-open-panel').addEventListener('click', () => {
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
      if (tab) {
        // Open DevTools programmatically isn't possible via extension API —
        // guide the user instead
        chrome.notifications?.create({
          type: 'basic',
          iconUrl: '../icons/icon48.png',
          title: 'AI Debug Assistant',
          message: 'Open DevTools (F12) and click the "AI Debug" panel tab.',
        });
      }
    });
    window.close();
  });

  document.getElementById('btn-side-panel').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) await chrome.sidePanel.open({ tabId: tab.id });
    window.close();
  });
}

init();
