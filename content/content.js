/**
 * Content script — injected into inspected pages.
 * Handles tool execution requests that need page-context access.
 * Most tools are executed via chrome.scripting.executeScript from panel.js
 * rather than this content script, but this file provides a message bridge
 * for cases where a persistent context is preferred.
 */

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== 'content') return;

  (async () => {
    try {
      const result = await executeContentTool(msg.tool, msg.args);
      sendResponse({ ok: true, result });
    } catch (e) {
      sendResponse({ ok: false, error: e.message });
    }
  })();

  return true; // async
});

async function executeContentTool(tool, args) {
  switch (tool) {
    case 'get_local_storage': {
      if (args?.key) {
        return { [args.key]: localStorage.getItem(args.key) };
      }
      const items = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        items[k] = localStorage.getItem(k);
      }
      return items;
    }

    case 'get_session_storage': {
      if (args?.key) {
        return { [args.key]: sessionStorage.getItem(args.key) };
      }
      const items = {};
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        items[k] = sessionStorage.getItem(k);
      }
      return items;
    }

    case 'get_performance_metrics': {
      const nav = performance.getEntriesByType('navigation')[0] || {};
      const paint = Object.fromEntries(
        performance.getEntriesByType('paint').map(e => [e.name, e.startTime])
      );
      return {
        navigation: {
          domContentLoaded: nav.domContentLoadedEventEnd - nav.startTime,
          load: nav.loadEventEnd - nav.startTime,
          firstByte: nav.responseStart - nav.requestStart,
          dns: nav.domainLookupEnd - nav.domainLookupStart,
          tcp: nav.connectEnd - nav.connectStart,
          request: nav.responseStart - nav.requestStart,
          response: nav.responseEnd - nav.responseStart,
        },
        paint,
        url: location.href,
        readyState: document.readyState,
      };
    }

    case 'get_memory_info': {
      const mem = performance.memory;
      if (!mem) return { error: 'performance.memory not available (non-Chrome or flag disabled)' };
      return {
        usedJSHeapSizeMB: (mem.usedJSHeapSize / 1e6).toFixed(2),
        totalJSHeapSizeMB: (mem.totalJSHeapSize / 1e6).toFixed(2),
        jsHeapSizeLimitMB: (mem.jsHeapSizeLimit / 1e6).toFixed(2),
      };
    }

    case 'get_resource_timings': {
      const limit = args?.limit || 20;
      return performance.getEntriesByType('resource')
        .slice(-limit)
        .map(e => ({
          name: e.name,
          type: e.initiatorType,
          duration: e.duration.toFixed(1),
          size: e.transferSize,
          startTime: e.startTime.toFixed(1),
        }));
    }

    default:
      throw new Error(`Unknown content tool: ${tool}`);
  }
}
