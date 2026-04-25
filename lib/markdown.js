/**
 * Lightweight Markdown renderer with syntax highlighting.
 * Handles: headers, bold/italic, code blocks, inline code,
 * lists, blockquotes, links, tables, horizontal rules.
 */

export function renderMarkdown(text) {
  if (!text) return '';

  const codeBlocks = [];
  const inlineCodes = [];

  // Extract fenced code blocks first so their content isn't processed
  text = text.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const i = codeBlocks.length;
    codeBlocks.push({ lang: lang.trim().toLowerCase(), code: code.trim() });
    return `\x00BLOCK${i}\x00`;
  });

  // Extract inline code
  text = text.replace(/`([^`\n]+)`/g, (_, code) => {
    const i = inlineCodes.length;
    inlineCodes.push(code);
    return `\x00INLINE${i}\x00`;
  });

  // Escape HTML in remaining text
  text = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  // Headers
  text = text
    .replace(/^###### (.+)$/gm, '<h6>$1</h6>')
    .replace(/^##### (.+)$/gm, '<h5>$1</h5>')
    .replace(/^#### (.+)$/gm, '<h4>$1</h4>')
    .replace(/^### (.+)$/gm, '<h3>$1</h3>')
    .replace(/^## (.+)$/gm, '<h2>$1</h2>')
    .replace(/^# (.+)$/gm, '<h1>$1</h1>');

  // Bold + italic combos before individual ones
  text = text
    .replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
    .replace(/___([^_\n]+)___/g, '<strong><em>$1</em></strong>')
    .replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
    .replace(/_([^_\s][^_\n]*)_/g, '<em>$1</em>');

  // Strikethrough
  text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');

  // Links
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

  // Blockquotes
  text = text.replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>');

  // Horizontal rules
  text = text.replace(/^(-{3,}|\*{3,}|_{3,})$/gm, '<hr>');

  // Lists — simple two-pass approach
  const lines = text.split('\n');
  const out = [];
  let inUl = false;
  let inOl = false;

  for (const line of lines) {
    const ulMatch = line.match(/^[ \t]*[-*+] (.+)$/);
    const olMatch = line.match(/^[ \t]*\d+\. (.+)$/);

    if (ulMatch) {
      if (inOl) { out.push('</ol>'); inOl = false; }
      if (!inUl) { out.push('<ul>'); inUl = true; }
      out.push(`<li>${ulMatch[1]}</li>`);
    } else if (olMatch) {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (!inOl) { out.push('<ol>'); inOl = true; }
      out.push(`<li>${olMatch[1]}</li>`);
    } else {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (inOl) { out.push('</ol>'); inOl = false; }
      out.push(line);
    }
  }
  if (inUl) out.push('</ul>');
  if (inOl) out.push('</ol>');
  text = out.join('\n');

  // Paragraphs — wrap plain text blocks
  const blocks = text.split(/\n\n+/);
  text = blocks.map(block => {
    const trimmed = block.trim();
    if (!trimmed) return '';
    if (/^<(h[1-6]|ul|ol|li|blockquote|hr|pre|div|table)/.test(trimmed)) return trimmed;
    if (/\x00(BLOCK|INLINE)/.test(trimmed)) return trimmed;
    return `<p>${trimmed.replace(/\n/g, '<br>')}</p>`;
  }).filter(Boolean).join('\n');

  // Restore inline code
  inlineCodes.forEach((code, i) => {
    const safe = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    text = text.replace(`\x00INLINE${i}\x00`, `<code class="inline-code">${safe}</code>`);
  });

  // Restore code blocks with highlighting
  codeBlocks.forEach(({ lang, code }, i) => {
    const highlighted = highlightCode(code, lang);
    const label = lang || 'text';
    const block = `<div class="code-block">
  <div class="code-block-header">
    <span class="code-lang">${label}</span>
    <button class="copy-btn" data-code="${encodeURIComponent(code)}">Copy</button>
  </div>
  <pre><code class="lang-${label}">${highlighted}</code></pre>
</div>`;
    text = text.split(`\x00BLOCK${i}\x00`).join(block);
  });

  return text;
}

function esc(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function highlightCode(code, lang) {
  const safe = esc(code);

  const JS_KW = /\b(const|let|var|function|class|return|if|else|for|while|do|switch|case|break|continue|new|delete|typeof|instanceof|in|of|async|await|try|catch|finally|throw|import|export|default|from|extends|super|this|true|false|null|undefined|void|yield|static|get|set)\b/g;
  const TS_KW = /\b(const|let|var|function|class|return|if|else|for|while|do|switch|case|break|continue|new|delete|typeof|instanceof|in|of|async|await|try|catch|finally|throw|import|export|default|from|extends|super|this|true|false|null|undefined|void|yield|static|get|set|interface|type|enum|implements|public|private|protected|readonly|abstract|declare|namespace|as)\b/g;
  const PY_KW = /\b(def|class|return|if|elif|else|for|while|in|not|and|or|import|from|as|pass|break|continue|try|except|finally|raise|with|yield|lambda|None|True|False|global|nonlocal|del|is|assert|async|await)\b/g;

  const applyJS = (s) => s
    .replace(/(\/\/[^\n]*)/g, '<span class="hl-comment">$1</span>')
    .replace(/(\/\*[\s\S]*?\*\/)/g, '<span class="hl-comment">$1</span>')
    .replace(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/g, '<span class="hl-string">$1</span>')
    .replace(JS_KW, '<span class="hl-keyword">$1</span>')
    .replace(/\b(\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b/g, '<span class="hl-number">$1</span>');

  const applyTS = (s) => s
    .replace(/(\/\/[^\n]*)/g, '<span class="hl-comment">$1</span>')
    .replace(/(\/\*[\s\S]*?\*\/)/g, '<span class="hl-comment">$1</span>')
    .replace(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/g, '<span class="hl-string">$1</span>')
    .replace(TS_KW, '<span class="hl-keyword">$1</span>')
    .replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="hl-number">$1</span>');

  switch (lang) {
    case 'js':
    case 'javascript':
    case 'jsx':
      return applyJS(safe);

    case 'ts':
    case 'typescript':
    case 'tsx':
      return applyTS(safe);

    case 'py':
    case 'python':
      return safe
        .replace(/(#[^\n]*)/g, '<span class="hl-comment">$1</span>')
        .replace(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|"""[\s\S]*?"""|\'\'\'[\s\S]*?\'\'\')/g, '<span class="hl-string">$1</span>')
        .replace(PY_KW, '<span class="hl-keyword">$1</span>')
        .replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="hl-number">$1</span>');

    case 'json':
      return safe
        .replace(/"([^"]+)"(\s*:)/g, '<span class="hl-key">"$1"</span>$2')
        .replace(/:\s*("(?:[^"\\]|\\.)*")/g, ': <span class="hl-string">$1</span>')
        .replace(/:\s*(true|false|null)\b/g, ': <span class="hl-keyword">$1</span>')
        .replace(/:\s*(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g, ': <span class="hl-number">$1</span>');

    case 'html':
    case 'xml':
      return safe
        .replace(/(&lt;!--[\s\S]*?--&gt;)/g, '<span class="hl-comment">$1</span>')
        .replace(/(&lt;\/?)([\w:-]+)/g, '$1<span class="hl-tag">$2</span>')
        .replace(/([\w:-]+)(?==&quot;|=')/g, '<span class="hl-attr">$1</span>');

    case 'css':
    case 'scss':
      return safe
        .replace(/(\/\*[\s\S]*?\*\/)/g, '<span class="hl-comment">$1</span>')
        .replace(/^([\w.#&:[\]>~*,\s-]+)(?=\s*\{)/gm, '<span class="hl-selector">$1</span>')
        .replace(/([\w-]+)(?=\s*:(?!\/))/g, '<span class="hl-prop">$1</span>')
        .replace(/:\s*([^;{}]+)/g, ': <span class="hl-value">$1</span>');

    case 'sh':
    case 'bash':
    case 'shell':
      return safe
        .replace(/(#[^\n]*)/g, '<span class="hl-comment">$1</span>')
        .replace(/("(?:[^"\\]|\\.)*"|'[^']*')/g, '<span class="hl-string">$1</span>')
        .replace(/\b(if|then|else|elif|fi|for|do|done|while|in|case|esac|function|return|export|local|echo|cd|ls|mkdir|rm|cp|mv|grep|sed|awk|cat|curl|git)\b/g, '<span class="hl-keyword">$1</span>');

    default:
      return safe;
  }
}
