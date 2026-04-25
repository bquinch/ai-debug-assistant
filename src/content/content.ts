chrome.runtime.onMessage.addListener(
  (
    msg: { target?: string; tool?: string; args?: Record<string, unknown> },
    _sender,
    sendResponse: (response: unknown) => void,
  ) => {
    if (msg.target !== 'content') return;

    (async () => {
      try {
        const result = await executeContentTool(msg.tool ?? '', msg.args ?? {});
        sendResponse({ ok: true, result });
      } catch (e) {
        sendResponse({ ok: false, error: (e as Error).message });
      }
    })();

    return true;
  },
);

const executeContentTool = async (
  tool: string,
  args: Record<string, unknown>,
): Promise<unknown> => {
  switch (tool) {
    case 'get_local_storage': {
      if (args?.key) {
        return { [args.key as string]: localStorage.getItem(args.key as string) };
      }
      const items: Record<string, string | null> = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) items[k] = localStorage.getItem(k);
      }
      return items;
    }

    case 'get_session_storage': {
      if (args?.key) {
        return { [args.key as string]: sessionStorage.getItem(args.key as string) };
      }
      const items: Record<string, string | null> = {};
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i);
        if (k) items[k] = sessionStorage.getItem(k);
      }
      return items;
    }

    case 'get_performance_metrics': {
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      const paint = Object.fromEntries(
        performance.getEntriesByType('paint').map((e) => [e.name, e.startTime]),
      );
      return {
        navigation: nav
          ? {
              domContentLoaded: nav.domContentLoadedEventEnd - nav.startTime,
              load: nav.loadEventEnd - nav.startTime,
              firstByte: nav.responseStart - nav.requestStart,
              dns: nav.domainLookupEnd - nav.domainLookupStart,
              tcp: nav.connectEnd - nav.connectStart,
              request: nav.responseStart - nav.requestStart,
              response: nav.responseEnd - nav.responseStart,
            }
          : null,
        paint,
        url: location.href,
        readyState: document.readyState,
      };
    }

    case 'get_memory_info': {
      const mem = (performance as unknown as { memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
      if (!mem) return { error: 'performance.memory not available' };
      return {
        usedJSHeapSizeMB: (mem.usedJSHeapSize / 1e6).toFixed(2),
        totalJSHeapSizeMB: (mem.totalJSHeapSize / 1e6).toFixed(2),
        jsHeapSizeLimitMB: (mem.jsHeapSizeLimit / 1e6).toFixed(2),
      };
    }

    case 'get_resource_timings': {
      const limit = (args?.limit as number) || 20;
      return performance.getEntriesByType('resource').slice(-limit).map((e) => ({
        name: e.name,
        type: (e as PerformanceResourceTiming).initiatorType,
        duration: e.duration.toFixed(1),
        size: (e as PerformanceResourceTiming).transferSize,
        startTime: e.startTime.toFixed(1),
      }));
    }

    default:
      throw new Error(`Unknown content tool: ${tool}`);
  }
};
