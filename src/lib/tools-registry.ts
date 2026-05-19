import type { ToolGroup, ToolGroupKey } from './types';
import { sanitizeSchemaForGemini } from './mcp-client';

export const TOOL_GROUPS: Record<ToolGroupKey, ToolGroup> = {
  dom: {
    label: 'DOM Inspector',
    description: 'Inspect HTML elements, computed styles, and page structure',
    icon: '🏗️',
    tools: [
      {
        name: 'get_page_html',
        description:
          'Get the full HTML source of the current page. Use this to understand the overall structure.',
        inputSchema: {
          type: 'object',
          properties: {
            selector: {
              type: 'string',
              description:
                'Optional CSS selector to get HTML of a specific element. If omitted, returns the full document.',
            },
          },
        },
      },
      {
        name: 'inspect_element',
        description:
          'Get detailed information about a DOM element: tag, attributes, text, bounding box.',
        inputSchema: {
          type: 'object',
          properties: {
            selector: {
              type: 'string',
              description: 'CSS selector for the element to inspect.',
            },
          },
          required: ['selector'],
        },
      },
      {
        name: 'find_elements',
        description:
          'Find all elements matching a CSS selector and return a summary of each.',
        inputSchema: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: 'CSS selector.' },
            limit: {
              type: 'number',
              description: 'Max number of elements to return (default 10).',
              default: 10,
            },
          },
          required: ['selector'],
        },
      },
      {
        name: 'get_computed_styles',
        description: 'Get computed CSS styles for an element.',
        inputSchema: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: 'CSS selector.' },
            properties: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Specific CSS property names to retrieve (e.g. ["color", "font-size"]). If omitted, returns common properties.',
            },
          },
          required: ['selector'],
        },
      },
      {
        name: 'get_accessibility_tree',
        description: 'Get the ARIA/accessibility tree of the page or a subtree.',
        inputSchema: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: 'Root element (defaults to body).' },
          },
        },
      },
      {
        name: 'get_page_info',
        description:
          'Get general metadata about the current page: URL, title, viewport size, scroll position, document dimensions, language, charset, readyState, device pixel ratio.',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'get_css_variables',
        description:
          'Get CSS custom properties (CSS variables, e.g. --color-primary) defined on :root or a specific element.',
        inputSchema: {
          type: 'object',
          properties: {
            selector: {
              type: 'string',
              description: 'Element to read variables from. Defaults to :root.',
            },
            prefix: {
              type: 'string',
              description: 'Optional prefix filter, e.g. "--color" to only return color variables.',
            },
          },
        },
      },
      {
        name: 'highlight_element',
        description:
          'Temporarily highlight a DOM element with a colored outline so you can identify it visually. Outline auto-removes after 3 seconds.',
        inputSchema: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: 'CSS selector of the element to highlight.' },
            color: { type: 'string', description: 'Outline color (default: red).' },
          },
          required: ['selector'],
        },
      },
      {
        name: 'diagnose_css',
        description:
          'Diagnose why an element looks wrong. Returns: full box model, visibility issues, all CSS rules from stylesheets that apply to the element (with source and specificity), layout context (flex/grid parent properties), typography, and stacking context.',
        inputSchema: {
          type: 'object',
          properties: {
            selector: {
              type: 'string',
              description: 'CSS selector of the element to diagnose.',
            },
          },
          required: ['selector'],
        },
      },
    ],
  },

  network: {
    label: 'Network Monitor',
    description: 'Inspect HTTP requests, responses, and timing',
    icon: '🌐',
    tools: [
      {
        name: 'get_network_requests',
        description: 'Get the list of recent network requests made by the page.',
        inputSchema: {
          type: 'object',
          properties: {
            limit: { type: 'number', description: 'Max requests to return (default 20).', default: 20 },
            filter: { type: 'string', description: 'Optional substring to filter URLs by.' },
            type: {
              type: 'string',
              enum: ['xhr', 'fetch', 'script', 'stylesheet', 'image', 'font', 'document', 'other'],
              description: 'Filter by resource type.',
            },
          },
        },
      },
    ],
  },

  console: {
    label: 'Console Logs',
    description: 'Read console output: logs, warnings, and errors',
    icon: '📋',
    tools: [
      {
        name: 'get_console_logs',
        description: 'Get recent console log entries (log, warn, error, info, debug).',
        inputSchema: {
          type: 'object',
          properties: {
            limit: { type: 'number', description: 'Max entries (default 50).', default: 50 },
            level: {
              type: 'string',
              enum: ['log', 'warn', 'error', 'info', 'debug', 'all'],
              description: 'Filter by level (default: all).',
              default: 'all',
            },
          },
        },
      },
      {
        name: 'execute_javascript',
        description:
          'Execute JavaScript in the page context and return the result. Use carefully.',
        inputSchema: {
          type: 'object',
          properties: {
            code: { type: 'string', description: 'JavaScript code to execute.' },
          },
          required: ['code'],
        },
      },
      {
        name: 'get_page_errors',
        description:
          'Get uncaught JavaScript errors and unhandled promise rejections captured since the page loaded.',
        inputSchema: {
          type: 'object',
          properties: {
            limit: { type: 'number', description: 'Max errors to return (default 20).', default: 20 },
          },
        },
      },
    ],
  },

  performance: {
    label: 'Performance',
    description: 'Measure load times, memory, and rendering performance',
    icon: '⚡',
    tools: [
      {
        name: 'get_performance_metrics',
        description:
          'Get page performance metrics: navigation timing, paint timing, LCP, FID, CLS.',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'get_memory_info',
        description: 'Get JavaScript heap memory usage.',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'get_resource_timings',
        description:
          'Get load timing for all page resources (scripts, stylesheets, images, etc.).',
        inputSchema: {
          type: 'object',
          properties: {
            limit: { type: 'number', description: 'Max resources to return (default 20).', default: 20 },
          },
        },
      },
    ],
  },

  storage: {
    label: 'Storage',
    description: 'Read localStorage, sessionStorage, and IndexedDB',
    icon: '🗄️',
    tools: [
      {
        name: 'get_local_storage',
        description: 'Read all localStorage entries for the current origin.',
        inputSchema: {
          type: 'object',
          properties: {
            key: { type: 'string', description: 'Specific key to read. If omitted, returns all entries.' },
          },
        },
      },
      {
        name: 'get_session_storage',
        description: 'Read all sessionStorage entries for the current origin.',
        inputSchema: {
          type: 'object',
          properties: {
            key: { type: 'string', description: 'Specific key to read. If omitted, returns all entries.' },
          },
        },
      },
      {
        name: 'set_local_storage',
        description:
          'Write or delete a localStorage entry. Useful for toggling feature flags or simulating state. Pass no value to delete the key.',
        inputSchema: {
          type: 'object',
          properties: {
            key: { type: 'string', description: 'The localStorage key.' },
            value: { type: 'string', description: 'Value to set. Omit to delete the key.' },
          },
          required: ['key'],
        },
      },
    ],
  },

  cookies: {
    label: 'Cookies',
    description: 'Inspect cookies for the current page',
    icon: '🍪',
    tools: [
      {
        name: 'get_cookies',
        description: 'Get cookies for the current page URL.',
        inputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Optional cookie name filter.' },
          },
        },
      },
    ],
  },
};

export const buildClaudeTools = (enabledGroups: Record<string, boolean>) =>
  Object.entries(TOOL_GROUPS)
    .filter(([key]) => enabledGroups[key])
    .flatMap(([, group]) =>
      group.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      })),
    );

export const buildGeminiTools = (enabledGroups: Record<string, boolean>) => {
  const functionDeclarations = Object.entries(TOOL_GROUPS)
    .filter(([key]) => enabledGroups[key])
    .flatMap(([, group]) =>
      group.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: sanitizeSchemaForGemini(tool.inputSchema),
      })),
    );
  return functionDeclarations.length > 0 ? [{ functionDeclarations }] : [];
};

export const getEnabledToolNames = (enabledGroups: Record<string, boolean>) =>
  Object.entries(TOOL_GROUPS)
    .filter(([key]) => enabledGroups[key])
    .flatMap(([, group]) => group.tools.map((t) => t.name));
