import type { Settings, CustomTool } from './types';

const DEFAULTS: Settings = {
  provider: 'claude',
  claudeApiKey: '',
  claudeModel: 'claude-opus-4-7',
  geminiApiKey: '',
  geminiModel: 'gemini-2.5-flash',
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
  systemPrompt:
    'You are an expert web developer and debugger. You have access to tools that let you inspect the current web page — its DOM, network traffic, console logs, performance metrics, and storage. Use these tools proactively to give accurate, specific answers. Always examine real data before drawing conclusions.',
};

export const getSettings = (): Promise<Settings> =>
  new Promise((resolve) => {
    chrome.storage.local.get(DEFAULTS, (result) => resolve(result as Settings));
  });

export const saveSettings = (partial: Partial<Settings>): Promise<void> =>
  new Promise((resolve) => {
    chrome.storage.local.set(partial, resolve);
  });

export const clearSettings = (): Promise<void> =>
  new Promise((resolve) => {
    chrome.storage.local.clear(resolve);
  });

export const getCustomTools = (): Promise<CustomTool[]> =>
  new Promise((resolve) => {
    chrome.storage.local.get({ customTools: [] }, (r) => resolve(r.customTools as CustomTool[]));
  });

export const saveCustomTools = (tools: CustomTool[]): Promise<void> =>
  new Promise((resolve) => {
    chrome.storage.local.set({ customTools: tools }, resolve);
  });
