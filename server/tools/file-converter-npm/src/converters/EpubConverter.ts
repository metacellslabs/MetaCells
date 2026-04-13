import JSZip from 'jszip';
import { ConversionResult, ConversionOptions, ImageInfo } from '../types';
import { parseXml, CheerioAPI } from '../utils/xml';
import { formatTable, formatMarkdownResult, heading, getMimeType } from '../utils/markdown';
import * as cheerio from 'cheerio';
import * as fs from 'fs';
import * as path from 'path';

export async function convertEpub(filePath: string, options: ConversionOptions = {}): Promise<ConversionResult> {
  const buffer = fs.readFileSync(filePath);
  const zip = await JSZip.loadAsync(buffer);
  const fileName = path.basename(filePath);

  const parts: string[] = [];
  const images: ImageInfo[] = [];

  parts.push(heading(1, fileName));
  parts.push('');

  const containerXml = await zip.file('META-INF/container.xml')?.async('text');
  if (!containerXml) {
    return { fileName, markdown: `# ${fileName}\n\n*Could not read EPUB container*\n`, images: [], suggestedName: fileName.replace(/\.[^.]+$/, '.md') };
  }

  const $container = parseXml(containerXml);
  const opfPath = $container('rootfile').attr('full-path');
  if (!opfPath) {
    return { fileName, markdown: `# ${fileName}\n\n*Could not find OPF file*\n`, images: [], suggestedName: fileName.replace(/\.[^.]+$/, '.md') };
  }

  const opfDir = opfPath.includes('/') ? opfPath.substring(0, opfPath.lastIndexOf('/')) : '';
  const opfXml = await zip.file(opfPath)?.async('text');
  if (!opfXml) {
    return { fileName, markdown: `# ${fileName}\n\n*Could not read OPF file*\n`, images: [], suggestedName: fileName.replace(/\.[^.]+$/, '.md') };
  }

  const $opf = parseXml(opfXml);

  const title = $opf('dc\\:title').text() || $opf('title').text();
  if (title) {
    parts[0] = heading(1, title);
  }

  const manifest = new Map<string, { href: string; mediaType: string }>();
  $opf('manifest item').each((_: number, item: any) => {
    const id = $opf(item).attr('id');
    const href = $opf(item).attr('href');
    const mediaType = $opf(item).attr('media-type') || '';
    if (id && href) manifest.set(id, { href, mediaType });
  });

  const spineItemRefs: string[] = [];
  $opf('spine itemref').each((_: number, ref: any) => {
    const idref = $opf(ref).attr('idref');
    if (idref) spineItemRefs.push(idref);
  });

  let chapterNum = 0;
  for (const idref of spineItemRefs) {
    const item = manifest.get(idref);
    if (!item) continue;
    if (!item.mediaType.includes('html') && !item.mediaType.includes('xml')) continue;

    const itemPath = opfDir ? `${opfDir}/${item.href}` : item.href;
    const chapterXml = await zip.file(itemPath)?.async('text');
    if (!chapterXml) continue;

    chapterNum++;
    const chapterContent = convertChapterToMarkdown(chapterXml, chapterNum);
    if (chapterContent.trim()) {
      parts.push(chapterContent);
      parts.push('');
      parts.push('---');
      parts.push('');
    }
  }

  if (options.extractImages !== false) {
    for (const [_id, item] of manifest) {
      if (!item.mediaType.startsWith('image/')) continue;
      const itemPath = opfDir ? `${opfDir}/${item.href}` : item.href;
      const file = zip.file(itemPath);
      if (!file) continue;

      const data = await file.async('nodebuffer');
      const ext = path.extname(item.href).slice(1).toLowerCase();

      images.push({
        originalPath: item.href,
        suggestedFileName: path.basename(item.href),
        mimeType: getMimeType(ext),
        isImportant: false,
        matchedTags: [],
        position: null,
        altText: `Image: ${path.basename(item.href)}`,
        width: null,
        height: null,
        detectedObjects: [],
        exportedPath: null,
        format: ext.toUpperCase(),
        metadata: null,
        extractedText: null,
        data: options.includeImageData ? data : null,
      });
    }
  }

  return {
    fileName,
    markdown: formatMarkdownResult(parts.join('\n')),
    images,
    suggestedName: fileName.replace(/\.[^.]+$/, '.md'),
  };
}

function convertChapterToMarkdown(html: string, chapterNum: number): string {
  const $ = cheerio.load(html, { xml: false });

  $('script, style, noscript').remove();

  const parts: string[] = [];
  const body = $('body');
  const root = body.length > 0 ? body : $.root();

  processNode(root, $, parts);

  const content = parts.join('\n').trim();

  if (content && !content.startsWith('#')) {
    return `${heading(2, `Chapter ${chapterNum}`)}\n\n${content}`;
  }

  return content;
}

function processNode(el: any, $: cheerio.CheerioAPI, parts: string[]): void {
  $(el).contents().each((_: number, node: any) => {
    if (node.type === 'text') {
      const text = (node.data || '').trim();
      if (text) parts.push(text);
      return;
    }

    if (node.type !== 'tag') return;

    const tag = (node.tagName || node.name || '').toLowerCase();
    const $el = $(node);

    switch (tag) {
      case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
        const level = parseInt(tag[1], 10);
        const text = $el.text().trim();
        if (text) { parts.push(''); parts.push(heading(level, text)); parts.push(''); }
        break;
      }
      case 'p':
      case 'div': {
        const text = $el.text().trim();
        if (text) { parts.push(''); parts.push(text); parts.push(''); }
        break;
      }
      case 'blockquote': {
        const text = $el.text().trim();
        if (text) { parts.push(''); parts.push(`> ${text.replace(/\n/g, '\n> ')}`); parts.push(''); }
        break;
      }
      case 'ul':
      case 'ol':
        parts.push('');
        $el.children('li').each((i: number, li: any) => {
          const text = $(li).text().trim();
          if (text) parts.push(tag === 'ol' ? `${i + 1}. ${text}` : `- ${text}`);
        });
        parts.push('');
        break;
      case 'br': parts.push(''); break;
      case 'hr': parts.push(''); parts.push('---'); parts.push(''); break;
      case 'strong': case 'b': { const t = $el.text().trim(); if (t) parts.push(`**${t}**`); break; }
      case 'em': case 'i': { const t = $el.text().trim(); if (t) parts.push(`*${t}*`); break; }
      case 'a': {
        const href = $el.attr('href') || '';
        const text = $el.text().trim();
        if (text && href && !href.startsWith('#')) parts.push(`[${text}](${href})`);
        else if (text) parts.push(text);
        break;
      }
      case 'pre': case 'code': {
        const text = $el.text().trim();
        if (text) {
          if (tag === 'pre') { parts.push(''); parts.push('```'); parts.push(text); parts.push('```'); parts.push(''); }
          else parts.push(`\`${text}\``);
        }
        break;
      }
      case 'table': {
        const rows: string[][] = [];
        $el.find('tr').each((__: number, tr: any) => {
          const cells: string[] = [];
          $(tr).find('th, td').each((___: number, td: any) => { cells.push($(td).text().trim()); });
          if (cells.length > 0) rows.push(cells);
        });
        if (rows.length > 0) { parts.push(''); parts.push(formatTable(rows[0], rows.slice(1))); parts.push(''); }
        break;
      }
      case 'img': break;
      default:
        processNode($el, $, parts);
        break;
    }
  });
}
