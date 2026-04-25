/**
 * DevTools registration page.
 * Creates the "AI Debug" panel in Chrome DevTools.
 */

chrome.devtools.panels.create(
  'AI Debug',
  '/icons/icon32.png',
  '/panel/panel.html',
  (panel) => {
    // Panel created — panel.js handles everything else
  }
);
