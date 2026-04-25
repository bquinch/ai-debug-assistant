import { getSettings, saveSettings, clearSettings } from '../lib/storage.js';

const DEFAULTS = {
  provider: 'claude',
  claudeApiKey: '',
  claudeModel: 'claude-opus-4-7',
  geminiApiKey: '',
  geminiModel: 'gemini-2.0-flash',
  mcpUrl: 'http://localhost:3000',
  mcpAuthToken: '',
  systemPrompt: 'You are an expert web developer and debugger. You have access to tools that let you inspect the current web page — its DOM, network traffic, console logs, performance metrics, and storage. Use these tools proactively to give accurate, specific answers. Always examine real data before drawing conclusions.',
};

let currentProvider = 'claude';

async function init() {
  const settings = await getSettings();

  // Populate fields
  document.getElementById('claudeApiKey').value = settings.claudeApiKey || '';
  document.getElementById('claudeModel').value = settings.claudeModel || 'claude-opus-4-7';
  document.getElementById('geminiApiKey').value = settings.geminiApiKey || '';
  document.getElementById('geminiModel').value = settings.geminiModel || 'gemini-2.0-flash';
  document.getElementById('mcpUrl').value = settings.mcpUrl || 'http://localhost:3000';
  document.getElementById('mcpAuthToken').value = settings.mcpAuthToken || '';
  document.getElementById('systemPrompt').value = settings.systemPrompt || DEFAULTS.systemPrompt;

  currentProvider = settings.provider || 'claude';
  activateProviderTab(currentProvider);

  bindEvents();
}

function activateProviderTab(provider) {
  document.querySelectorAll('.provider-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.provider === provider);
  });
  document.querySelectorAll('.provider-config').forEach(div => {
    div.classList.toggle('active', div.id === `config-${provider}`);
  });
  currentProvider = provider;
}

function bindEvents() {
  // Provider tabs
  document.querySelectorAll('.provider-tab').forEach(btn => {
    btn.addEventListener('click', () => activateProviderTab(btn.dataset.provider));
  });

  // Test buttons
  document.getElementById('test-claude').addEventListener('click', () => testProvider('claude'));
  document.getElementById('test-gemini').addEventListener('click', () => testProvider('gemini'));
  document.getElementById('test-mcp').addEventListener('click', () => testProvider('mcp'));
  document.getElementById('test-window-ai').addEventListener('click', () => testProvider('window-ai'));

  // Save
  document.getElementById('btn-save').addEventListener('click', saveAll);

  // Reset
  document.getElementById('btn-reset').addEventListener('click', async () => {
    if (!confirm('Reset all settings to defaults?')) return;
    await clearSettings();
    location.reload();
  });
}

async function testProvider(provider) {
  const resultEl = document.getElementById(`result-${provider}`);
  resultEl.textContent = 'Testing…';
  resultEl.className = 'test-result';

  const settings = buildSettingsSnapshot();
  settings.provider = provider;

  const res = await chrome.runtime.sendMessage({ type: 'validate_connection', settings });

  if (res.ok) {
    resultEl.textContent = '✓ Connected';
    resultEl.className = 'test-result ok';
  } else {
    resultEl.textContent = `✗ ${res.error}`;
    resultEl.className = 'test-result error';
  }
}

function buildSettingsSnapshot() {
  return {
    provider: currentProvider,
    claudeApiKey: document.getElementById('claudeApiKey').value.trim(),
    claudeModel: document.getElementById('claudeModel').value,
    geminiApiKey: document.getElementById('geminiApiKey').value.trim(),
    geminiModel: document.getElementById('geminiModel').value,
    mcpUrl: document.getElementById('mcpUrl').value.trim(),
    mcpAuthToken: document.getElementById('mcpAuthToken').value.trim(),
    systemPrompt: document.getElementById('systemPrompt').value.trim(),
  };
}

async function saveAll() {
  const settings = buildSettingsSnapshot();

  // Preserve tools config (don't overwrite from settings page)
  const existing = await getSettings();
  await saveSettings({ ...settings, tools: existing.tools });

  const msg = document.getElementById('save-msg');
  msg.classList.add('show');
  setTimeout(() => msg.classList.remove('show'), 2500);
}

init();
