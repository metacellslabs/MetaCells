import JSZip from 'jszip';
import { ConversionResult, ConversionOptions, ImageInfo } from '../types';
import { parseXml, getTextContent, CheerioAPI } from '../utils/xml';
import { formatTable, formatMarkdownResult, heading, bold, italic, getMimeType } from '../utils/markdown';
import * as fs from 'fs';
import * as path from 'path';

interface OdtStyle {
  parentStyleName: string | null;
  outlineLevel: number | null;
  isBold: boolean;
  isItalic: boolean;
}

export async function convertOdt(filePath: string, options: ConversionOptions = {}): Promise<ConversionResult> {
  const buffer = fs.readFileSync(filePath);
  const zip = await JSZip.loadAsync(buffer);
  const fileName = path.basename(filePath);

  const styles = await parseOdtStyles(zip);

  const contentXml = await zip.file('content.xml')?.async('text');
  if (!contentXml) {
    return {
      fileName,
      markdown: `# ${fileName}\n\n*Could not read document content*\n`,
      images: [],
      suggestedName: fileName.replace(/\.[^.]+$/, '.md'),
    };
  }

  const $ = parseXml(contentXml);
  parseAutoStyles($, styles);

  const parts: string[] = [];
  const images: ImageInfo[] = [];

  parts.push(heading(1, fileName));
  parts.push('');

  const body = $('office\\:body office\\:text');
  body.children().each((_: number, el: any) => {
    const tagName = el.tagName || el.name || '';
    processElement(tagName, $(el), $, styles, parts, 0);
  });

  if (options.extractImages !== false) {
    const imgFiles = Object.keys(zip.files).filter(f =>
      f.match(/^Pictures\/.*\.(png|jpe?g|gif|bmp|tiff?|webp|svg)$/i)
    );

    for (const imgPath of imgFiles) {
      const data = await zip.file(imgPath)!.async('nodebuffer');
      const ext = path.extname(imgPath).slice(1).toLowerCase();

      images.push({
        originalPath: imgPath,
        suggestedFileName: path.basename(imgPath),
        mimeType: getMimeType(ext),
        isImportant: false,
        matchedTags: [],
        position: null,
        altText: `Image: ${path.basename(imgPath)}`,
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

async function parseOdtStyles(zip: JSZip): Promise<Map<string, OdtStyle>> {
  const stylesMap = new Map<string, OdtStyle>();
  const stylesXml = await zip.file('styles.xml')?.async('text');
  if (stylesXml) {
    extractStyles(parseXml(stylesXml), stylesMap);
  }
  return stylesMap;
}

function parseAutoStyles($: CheerioAPI, stylesMap: Map<string, OdtStyle>): void {
  extractStyles($, stylesMap);
}

function extractStyles($: CheerioAPI, stylesMap: Map<string, OdtStyle>): void {
  $('style\\:style').each((_: number, el: any) => {
    const name = $(el).attr('style:name');
    if (!name) return;

    const parentName = $(el).attr('style:parent-style-name') || null;
    const outlineLevel = $(el).attr('style:default-outline-level');
    const textProps = $(el).find('style\\:text-properties');
    const fontWeight = textProps.attr('fo:font-weight') || '';
    const fontStyle = textProps.attr('fo:font-style') || '';

    stylesMap.set(name, {
      parentStyleName: parentName,
      outlineLevel: outlineLevel ? parseInt(outlineLevel, 10) : null,
      isBold: fontWeight === 'bold',
      isItalic: fontStyle === 'italic',
    });
  });
}

function resolveStyle(styleName: string | null, styles: Map<string, OdtStyle>, prop: 'outlineLevel' | 'isBold' | 'isItalic'): any {
  const visited = new Set<string>();
  let current = styleName;
  while (current && !visited.has(current)) {
    visited.add(current);
    const style = styles.get(current);
    if (!style) return prop === 'outlineLevel' ? null : false;
    if (prop === 'outlineLevel' && style.outlineLevel !== null) return style.outlineLevel;
    if (prop === 'isBold' && style.isBold) return true;
    if (prop === 'isItalic' && style.isItalic) return true;
    current = style.parentStyleName;
  }
  return prop === 'outlineLevel' ? null : false;
}

function processElement(
  tagName: string,
  el: any,
  $: CheerioAPI,
  styles: Map<string, OdtStyle>,
  parts: string[],
  listLevel: number,
): void {
  if (tagName === 'text:p') {
    const styleName = el.attr('text:style-name') || null;
    const text = extractFormattedText(el, $, styles);
    if (!text.trim()) { parts.push(''); return; }

    const outlineLevel = resolveStyle(styleName, styles, 'outlineLevel');
    if (outlineLevel !== null) {
      parts.push(heading(outlineLevel, text));
    } else {
      parts.push(text);
    }
  } else if (tagName === 'text:h') {
    const level = parseInt(el.attr('text:outline-level') || '1', 10);
    const text = extractFormattedText(el, $, styles);
    if (text.trim()) {
      parts.push(heading(level, text));
      parts.push('');
    }
  } else if (tagName === 'text:list') {
    el.children().each((_: number, item: any) => {
      const itemTag = item.tagName || item.name || '';
      if (itemTag === 'text:list-item') {
        const indent = '  '.repeat(listLevel);
        $(item).children().each((__: number, child: any) => {
          const childTag = child.tagName || child.name || '';
          if (childTag === 'text:p') {
            const text = extractFormattedText($(child), $, styles);
            if (text.trim()) {
              parts.push(`${indent}- ${text}`);
            }
          } else if (childTag === 'text:list') {
            processElement(childTag, $(child), $, styles, parts, listLevel + 1);
          }
        });
      }
    });
  } else if (tagName === 'table:table') {
    const rows: string[][] = [];
    el.find('table\\:table-row').each((_: number, tr: any) => {
      const cells: string[] = [];
      $(tr).find('table\\:table-cell').each((__: number, tc: any) => {
        const cellTexts: string[] = [];
        $(tc).find('text\\:p').each((___: number, p: any) => {
          cellTexts.push(getTextContent($(p), $));
        });
        cells.push(cellTexts.join(' ').trim());
      });
      rows.push(cells);
    });
    if (rows.length > 0) {
      parts.push('');
      parts.push(formatTable(rows[0], rows.slice(1)));
      parts.push('');
    }
  }
}

function extractFormattedText(el: any, $: CheerioAPI, styles: Map<string, OdtStyle>): string {
  const textParts: string[] = [];

  $(el).contents().each((_: number, node: any) => {
    if (node.type === 'text') {
      textParts.push(node.data || '');
    } else if (node.type === 'tag') {
      const tag = node.tagName || node.name || '';

      if (tag === 'text:span') {
        const spanStyle = $(node).attr('text:style-name') || null;
        const text = getTextContent($(node), $);
        if (!text.trim()) { textParts.push(text); return; }

        const isBoldStyle = resolveStyle(spanStyle, styles, 'isBold');
        const isItalicStyle = resolveStyle(spanStyle, styles, 'isItalic');

        if (isBoldStyle && isItalicStyle) {
          textParts.push(`***${text.trim()}***`);
        } else if (isBoldStyle) {
          textParts.push(bold(text));
        } else if (isItalicStyle) {
          textParts.push(italic(text));
        } else {
          textParts.push(text);
        }
      } else if (tag === 'text:tab') {
        textParts.push('\t');
      } else if (tag === 'text:line-break') {
        textParts.push('\n');
      } else if (tag === 'text:s') {
        const count = parseInt($(node).attr('text:c') || '1', 10);
        textParts.push(' '.repeat(count));
      } else if (tag === 'text:a') {
        const href = $(node).attr('xlink:href') || '';
        const text = getTextContent($(node), $);
        if (href && text.trim()) {
          textParts.push(`[${text.trim()}](${href})`);
        } else {
          textParts.push(text);
        }
      } else {
        textParts.push(getTextContent($(node), $));
      }
    }
  });

  return textParts.join('');
}
