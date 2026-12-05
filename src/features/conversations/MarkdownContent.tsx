import { useMemo } from 'react';
import { marked } from 'marked';
import markedKatex from 'marked-katex-extension';
import 'katex/dist/katex.min.css';
marked.setOptions({ breaks: true, gfm: true });
// `nonStandard` also recognizes `$...$` when followed immediately by CJK
// punctuation, which is common in table cells such as `$x\\le r$（Singleton）`.
marked.use(markedKatex({ throwOnError: false, nonStandard: true }));

// Lightweight, safe-enough markdown rendering for assistant replies.
// We disallow raw HTML by escaping it first so model output can't inject scripts.
export function renderMarkdown(source: string) {
  // Models often emit LaTeX's `\\[...\\]` / `\\(...\\)` delimiters instead
  // of Markdown's `$$...$$` / `$...$`. Normalize both forms before marked
  // sees the text so display equations are rendered by KaTeX consistently.
  // Providers sometimes return already HTML-escaped Markdown (`&gt;`,
  // `&lt;`, `&amp;`). Decode those entities once so comparison operators and
  // formulas are rendered as content instead of being shown as source text.
  const decodedEntities = source
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
  const normalizedMath = sanitizeMathDelimiters(decodedEntities)
    .replace(/\\\[([\s\S]*?)\\\]/g, '\n$$\n$1\n$$\n')
    .replace(/\\\(([\s\S]*?)\\\)/g, (_match, expression: string) => `$${expression}$`);
  const escaped = normalizedMath
    // Escape actual HTML-looking tags while preserving comparison operators
    // inside formulas (`<2`, `d<n`). Escaping every `<` would turn a decoded
    // `&lt;` back into an entity and makes KaTeX emit a red `.katex-error`.
    .replace(/<(?=[A-Za-z/!?])/g, '&lt;');
  return marked.parse(escaped, { async: false }) as string;
}

/**
 * Models occasionally stream or emit unmatched dollar delimiters. The KaTeX
 * extension then pairs a trailing `$` with a later one and tries to parse an
 * entire Chinese sentence as mathematics. Keep those fragments readable as
 * plain text while leaving complete LaTeX expressions untouched.
 */
function sanitizeMathDelimiters(source: string) {
  let output = '';
  let cursor = 0;
  while (cursor < source.length) {
    const open = source.indexOf('$', cursor);
    if (open < 0) {
      output += source.slice(cursor);
      break;
    }
    output += source.slice(cursor, open);
    const close = source.indexOf('$', open + 1);
    if (close < 0) {
      output += source.slice(open + 1);
      break;
    }
    const expression = source.slice(open + 1, close);
    const hasCjk = /[\u3400-\u9fff]/.test(expression);
    const hasTextCommand = /\\text\s*\{/.test(expression);
    const hasLatexCommand = /\\[a-zA-Z]+/.test(expression);
    const looksLikeMalformedMath = hasCjk && !hasTextCommand;
    output += looksLikeMalformedMath || (!hasLatexCommand && /[；））]/.test(expression))
      ? expression
      : `$${expression}$`;
    cursor = close + 1;
  }
  return output;
}

export function MarkdownContent({ source }: { source: string }) {
  const html = useMemo(() => renderMarkdown(source), [source]);
  // eslint-disable-next-line react/no-danger
  return <div className="markdown-body" dangerouslySetInnerHTML={{ __html: html }} />;
}
