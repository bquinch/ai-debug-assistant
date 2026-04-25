/**
 * Typed wrappers around chrome.storage.local.
 * API keys are stored as-is (Chrome storage is local-only, not synced by default).
 * Never use chrome.storage.sync for secrets.
 */

const DEFAULTS = {
  provider: 'claude',
  claudeApiKey: '',
  claudeModel: 'claude-opus-4-7',
  geminiApiKey: '',
  geminiModel: 'gemini-2.0-flash',
  mcpUrl: 'http://localhost:3000',
  mcpAuthToken: '',
  tools: {
    dom: true,
    network: true,
    console: true,
    performance: false,
    storage: false,
    cookies: false,
  },
  systemPrompt: 'You are an expert web developer and debugger. You have access to tools that let you inspect the current web page — its DOM, network traffic, console logs, performance metrics, and storage. Use these tools proactively to give accurate, specific answers. Always examine real data before drawing conclusions.',
};

export async function getSettings() {
  return new Promise((resolve) => {
    chrome.storage.local.get(DEFAULTS, (result) => resolve(result));
  });
}

export async function saveSettings(partial) {
  return new Promise((resolve) => {
    chrome.storage.local.set(partial, resolve);
  });
}

export async function clearSettings() {
  return new Promise((resolve) => {
    chrome.storage.local.clear(resolve);
  });
}
