import * as cheerio from 'cheerio';
import { ConversionResult, ConversionOptions } from '../types';
import { formatTable, formatMarkdownResult, heading } from '../utils/markdown';
import * as fs from 'fs';
import * as path from 'path';

export async function convertHtml(filePath: string, _options: ConversionOptions = {}): Promise<ConversionResult> {
  const html = fs.readFileSync(filePath, 'utf-8');
  const fileName = path.basename(filePath);
  const markdown = convertHtmlString(html, fileName);

  return {
    fileName,
    markdown,
    images: [],
    suggestedName: fileName.replace(/\.[^.]+$/, '.md'),
  };
}

export function convertHtmlString(html: string, title?: string): string {
  const $ = cheerio.load(html);

  $('script, style, noscript, iframe, object, embed').remove();

  const parts: string[] = [];
  const pageTitle = title || $('title').text().trim() || 'Document';
  parts.push(heading(1, pageTitle));
  parts.push('');

  // Try semantic sections first — pick the outermost container to avoid duplication
  let main = $('[role="main"]');
  if (main.length === 0) main = $('main');
  if (main.length === 0) main = $('article');

  if (main.length > 0) {
    // Only process the first matching element to avoid duplicates
    processChildren($(main[0]), $, parts, 0);
  } else {
    const body = $('body');
    if (body.length > 0) {
      processChildren(body, $, parts, 0);
    } else {
      processChildren($.root() as any, $, parts, 0);
    }
  }

  return formatMarkdownResult(parts.join('\n'));
}

function processChildren(el: any, $: cheerio.CheerioAPI, parts: string[], depth: number): void {
  if (depth > 50) return;

  $(el).contents().each((_: number, node: any) => {
    if (node.type === 'text') {
      const text = (node.data || '').trim();
      if (text) parts.push(text);
      return;
    }

    if (node.type !== 'tag') return;

    const tag = (node.tagName || node.name || '').toLowerCase();
    const $node = $(node);

    // Skip hidden elements
    const style = $node.attr('style') || '';
    if (style.includes('display:none') || style.includes('display: none')) return;
    if ($node.attr('hidden') !== undefined) return;
    if ($node.attr('aria-hidden') === 'true') return;

    switch (tag) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
        const level = parseInt(tag[1], 10);
        const text = $node.text().trim();
        if (text) { parts.push(''); parts.push(heading(level, text)); parts.push(''); }
        break;
      }

      case 'p': {
        const text = processInlineText($node, $);
        if (text.trim()) { parts.push(''); parts.push(text); parts.push(''); }
        break;
      }

      case 'br': parts.push(''); break;
      case 'hr': parts.push(''); parts.push('---'); parts.push(''); break;

      case 'blockquote': {
        const inner: string[] = [];
        processChildren($node, $, inner, depth + 1);
        const text = inner.join('\n').trim();
        if (text) { parts.push(''); parts.push(text.split('\n').map(line => `> ${line}`).join('\n')); parts.push(''); }
        break;
      }

      case 'ul':
        parts.push('');
        $node.children('li').each((__: number, li: any) => {
          const text = processInlineText($(li), $);
          if (text.trim()) parts.push(`- ${text.trim()}`);
        });
        parts.push('');
        break;

      case 'ol':
        parts.push('');
        $node.children('li').each((i: number, li: any) => {
          const text = processInlineText($(li), $);
          if (text.trim()) parts.push(`${i + 1}. ${text.trim()}`);
        });
        parts.push('');
        break;

      case 'dl':
        parts.push('');
        $node.children().each((__: number, child: any) => {
          const childTag = (child.tagName || '').toLowerCase();
          if (childTag === 'dt') parts.push(`**${$(child).text().trim()}**`);
          else if (childTag === 'dd') { parts.push(`: ${$(child).text().trim()}`); parts.push(''); }
        });
        break;

      case 'pre': {
        const codeEl = $node.find('code');
        const text = codeEl.length > 0 ? codeEl.text() : $node.text();
        const lang = codeEl.attr('class')?.match(/language-(\w+)/)?.[1] || '';
        if (text.trim()) { parts.push(''); parts.push(`\`\`\`${lang}`); parts.push(text.trimEnd()); parts.push('```'); parts.push(''); }
        break;
      }

      case 'code': {
        const text = $node.text().trim();
        if (text) parts.push(`\`${text}\``);
        break;
      }

      case 'table':
        processHtmlTable($node, $, parts);
        break;

      case 'figure': {
        const caption = $node.find('figcaption').text().trim();
        if (caption) { parts.push(''); parts.push(`*${caption}*`); parts.push(''); }
        break;
      }

      case 'details': {
        const summary = $node.find('summary').text().trim();
        if (summary) { parts.push(''); parts.push(`**${summary}**`); parts.push(''); }
        $node.children().not('summary').each((__: number, child: any) => {
          processChildren($(child), $, parts, depth + 1);
        });
        break;
      }

      case 'nav': case 'footer': case 'aside': break;

      case 'img': {
        const alt = $node.attr('alt')?.trim();
        if (alt) parts.push(`*[Image: ${alt}]*`);
        break;
      }

      case 'a': {
        const href = $node.attr('href') || '';
        const text = $node.text().trim();
        if (text && href && !href.startsWith('#') && !href.startsWith('javascript:')) parts.push(`[${text}](${href})`);
        else if (text) parts.push(text);
        break;
      }

      case 'strong': case 'b': { const t = $node.text().trim(); if (t) parts.push(`**${t}**`); break; }
      case 'em': case 'i': { const t = $node.text().trim(); if (t) parts.push(`*${t}*`); break; }
      case 's': case 'strike': case 'del': { const t = $node.text().trim(); if (t) parts.push(`~~${t}~~`); break; }

      default:
        processChildren($node, $, parts, depth + 1);
        break;
    }
  });
}

function processInlineText(el: any, $: cheerio.CheerioAPI): string {
  const parts: string[] = [];

  $(el).contents().each((_: number, node: any) => {
    if (node.type === 'text') {
      parts.push(node.data || '');
      return;
    }
    if (node.type !== 'tag') return;

    const tag = (node.tagName || node.name || '').toLowerCase();
    const $el = $(node);

    switch (tag) {
      case 'strong': case 'b': { const t = $el.text().trim(); if (t) parts.push(`**${t}**`); break; }
      case 'em': case 'i': { const t = $el.text().trim(); if (t) parts.push(`*${t}*`); break; }
      case 'code': { const t = $el.text().trim(); if (t) parts.push(`\`${t}\``); break; }
      case 'a': {
        const href = $el.attr('href') || '';
        const text = $el.text().trim();
        if (text && href && !href.startsWith('#') && !href.startsWith('javascript:')) parts.push(`[${text}](${href})`);
        else if (text) parts.push(text);
        break;
      }
      case 'br': parts.push('  \n'); break;
      case 's': case 'strike': case 'del': { const t = $el.text().trim(); if (t) parts.push(`~~${t}~~`); break; }
      case 'img': { const alt = $el.attr('alt')?.trim(); if (alt) parts.push(`*[Image: ${alt}]*`); break; }
      default: parts.push(processInlineText($el, $)); break;
    }
  });

  return parts.join('');
}

function processHtmlTable(el: any, $: cheerio.CheerioAPI, parts: string[]): void {
  const rows: string[][] = [];

  el.find('tr').each((_: number, tr: any) => {
    const cells: string[] = [];
    $(tr).find('th, td').each((__: number, td: any) => {
      cells.push($(td).text().trim());
    });
    if (cells.length > 0) rows.push(cells);
  });

  if (rows.length > 0) {
    parts.push('');
    parts.push(formatTable(rows[0], rows.slice(1)));
    parts.push('');
  }
}
