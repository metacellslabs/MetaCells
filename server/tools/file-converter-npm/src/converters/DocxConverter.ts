import JSZip from 'jszip';
import { ConversionResult, ConversionOptions, ImageInfo } from '../types';
import { parseXml, getTextContent, CheerioAPI } from '../utils/xml';
import { formatTable, formatMarkdownResult, heading, bold, italic, getMimeType } from '../utils/markdown';
import * as fs from 'fs';
import * as path from 'path';

interface StyleInfo {
  outlineLevel: number | null;
  isBold: boolean;
  isItalic: boolean;
  parentStyleId: string | null;
}

interface NumberingInfo {
  numId: string;
  abstractNumId: string;
  levels: Map<number, { format: string; text: string }>;
}

export async function convertDocx(filePath: string, options: ConversionOptions = {}): Promise<ConversionResult> {
  const buffer = fs.readFileSync(filePath);
  const zip = await JSZip.loadAsync(buffer);
  const fileName = path.basename(filePath);

  const styles = await parseStyles(zip);
  const numbering = await parseNumbering(zip);
  const rels = await parseRelationships(zip);

  const docXml = await zip.file('word/document.xml')?.async('text');
  if (!docXml) {
    return {
      fileName,
      markdown: `# ${fileName}\n\n*Could not read document content*\n`,
      images: [],
      suggestedName: fileName.replace(/\.[^.]+$/, '.md'),
    };
  }

  const $ = parseXml(docXml);
  const parts: string[] = [];
  const images: ImageInfo[] = [];

  parts.push(heading(1, fileName));
  parts.push('');

  $('w\\:body').children().each((_: number, el: any) => {
    const tagName = el.tagName || el.name || '';

    if (tagName === 'w:p') {
      const result = processParagraph($(el), $, styles, numbering);
      if (result !== null) {
        parts.push(result);
      }
    } else if (tagName === 'w:tbl') {
      const table = processTable($(el), $);
      parts.push('');
      parts.push(table);
      parts.push('');
    }
  });

  if (options.extractImages !== false) {
    const extractedImages = await extractImages(zip, rels, options);
    images.push(...extractedImages);
  }

  return {
    fileName,
    markdown: formatMarkdownResult(parts.join('\n')),
    images,
    suggestedName: fileName.replace(/\.[^.]+$/, '.md'),
  };
}

async function parseStyles(zip: JSZip): Promise<Map<string, StyleInfo>> {
  const stylesMap = new Map<string, StyleInfo>();

  const stylesXml = await zip.file('word/styles.xml')?.async('text');
  if (!stylesXml) return stylesMap;

  const $ = parseXml(stylesXml);

  $('w\\:style').each((_: number, el: any) => {
    const styleId = $(el).attr('w:styleId');
    if (!styleId) return;

    const outlineLvl = $(el).find('w\\:outlineLvl').attr('w:val');
    const parentId = $(el).find('w\\:basedOn').attr('w:val') || null;
    const isBold = $(el).find('w\\:rPr > w\\:b').length > 0;
    const isItalic = $(el).find('w\\:rPr > w\\:i').length > 0;

    stylesMap.set(styleId, {
      outlineLevel: outlineLvl !== undefined ? parseInt(outlineLvl, 10) : null,
      isBold,
      isItalic,
      parentStyleId: parentId,
    });
  });

  return stylesMap;
}

async function parseNumbering(zip: JSZip): Promise<Map<string, NumberingInfo>> {
  const numberingMap = new Map<string, NumberingInfo>();

  const numXml = await zip.file('word/numbering.xml')?.async('text');
  if (!numXml) return numberingMap;

  const $ = parseXml(numXml);

  const abstractNums = new Map<string, Map<number, { format: string; text: string }>>();

  $('w\\:abstractNum').each((_: number, el: any) => {
    const id = $(el).attr('w:abstractNumId');
    if (!id) return;

    const levels = new Map<number, { format: string; text: string }>();
    $(el).find('w\\:lvl').each((__: number, lvl: any) => {
      const ilvl = parseInt($(lvl).attr('w:ilvl') || '0', 10);
      const fmt = $(lvl).find('w\\:numFmt').attr('w:val') || 'bullet';
      const text = $(lvl).find('w\\:lvlText').attr('w:val') || '';
      levels.set(ilvl, { format: fmt, text });
    });

    abstractNums.set(id, levels);
  });

  $('w\\:num').each((_: number, el: any) => {
    const numId = $(el).attr('w:numId');
    const abstractNumIdRef = $(el).find('w\\:abstractNumId').attr('w:val');
    if (!numId || !abstractNumIdRef) return;

    const levels = abstractNums.get(abstractNumIdRef) || new Map();
    numberingMap.set(numId, {
      numId,
      abstractNumId: abstractNumIdRef,
      levels,
    });
  });

  return numberingMap;
}

async function parseRelationships(zip: JSZip): Promise<Map<string, string>> {
  const rels = new Map<string, string>();

  const relsXml = await zip.file('word/_rels/document.xml.rels')?.async('text');
  if (!relsXml) return rels;

  const $ = parseXml(relsXml);
  $('Relationship').each((_: number, el: any) => {
    const id = $(el).attr('Id');
    const target = $(el).attr('Target');
    if (id && target) {
      rels.set(id, target);
    }
  });

  return rels;
}

function resolveOutlineLevel(styleId: string | null, styles: Map<string, StyleInfo>): number | null {
  const visited = new Set<string>();
  let current = styleId;

  while (current && !visited.has(current)) {
    visited.add(current);
    const style = styles.get(current);
    if (!style) return null;
    if (style.outlineLevel !== null) return style.outlineLevel;
    current = style.parentStyleId;
  }

  return null;
}

function processParagraph(
  pEl: any,
  $: CheerioAPI,
  styles: Map<string, StyleInfo>,
  numbering: Map<string, NumberingInfo>,
): string | null {
  const pStyleId = pEl.find('w\\:pPr > w\\:pStyle').attr('w:val') || null;

  let outlineLevel = resolveOutlineLevel(pStyleId, styles);

  if (outlineLevel === null && pStyleId) {
    const match = pStyleId.match(/^[Hh]eading(\d)$/);
    if (match) {
      outlineLevel = parseInt(match[1], 10) - 1;
    }
  }

  const numId = pEl.find('w\\:pPr > w\\:numPr > w\\:numId').attr('w:val');
  const ilvl = parseInt(pEl.find('w\\:pPr > w\\:numPr > w\\:ilvl').attr('w:val') || '0', 10);

  const textParts: string[] = [];
  pEl.find('w\\:r').each((_: number, run: any) => {
    const rEl = $(run);
    const text = getTextContent(rEl.find('w\\:t'), $);
    if (!text) return;

    const isBoldEl = rEl.find('w\\:rPr > w\\:b');
    const isItalicEl = rEl.find('w\\:rPr > w\\:i');
    const isBoldFlag = isBoldEl.length > 0 && isBoldEl.attr('w:val') !== '0';
    const isItalicFlag = isItalicEl.length > 0 && isItalicEl.attr('w:val') !== '0';

    let formatted = text;
    if (isBoldFlag && isItalicFlag) {
      formatted = `***${text.trim()}***`;
    } else if (isBoldFlag) {
      formatted = bold(text);
    } else if (isItalicFlag) {
      formatted = italic(text);
    }

    textParts.push(formatted);
  });

  const fullText = textParts.join('').trim();

  if (!fullText) return '';

  if (outlineLevel !== null) {
    return heading(outlineLevel + 1, fullText);
  }

  if (numId && numId !== '0') {
    const indent = '  '.repeat(ilvl);
    const numInfo = numbering.get(numId);
    const levelInfo = numInfo?.levels.get(ilvl);
    const isOrdered = levelInfo && levelInfo.format !== 'bullet';

    if (isOrdered) {
      return `${indent}1. ${fullText}`;
    } else {
      return `${indent}- ${fullText}`;
    }
  }

  return fullText;
}

function processTable(tblEl: any, $: CheerioAPI): string {
  const rows: string[][] = [];

  tblEl.find('w\\:tr').each((_: number, tr: any) => {
    const cells: string[] = [];
    $(tr).find('w\\:tc').each((__: number, tc: any) => {
      const cellParts: string[] = [];
      $(tc).find('w\\:p').each((___: number, p: any) => {
        const textParts: string[] = [];
        $(p).find('w\\:r w\\:t').each((____: number, t: any) => {
          textParts.push(getTextContent($(t), $));
        });
        cellParts.push(textParts.join(''));
      });
      cells.push(cellParts.join(' ').trim());
    });
    rows.push(cells);
  });

  if (rows.length === 0) return '';

  return formatTable(rows[0], rows.slice(1));
}

async function extractImages(zip: JSZip, rels: Map<string, string>, options: ConversionOptions): Promise<ImageInfo[]> {
  const images: ImageInfo[] = [];

  for (const [_relId, target] of rels) {
    if (!target.match(/\.(png|jpe?g|gif|bmp|tiff?|webp|emf|wmf|svg)$/i)) continue;

    const imgPath = target.startsWith('/') ? target.slice(1) : `word/${target}`;
    const file = zip.file(imgPath);
    if (!file) continue;

    const ext = path.extname(target).slice(1).toLowerCase();
    const data = await file.async('nodebuffer');

    const imageInfo: ImageInfo = {
      originalPath: target,
      suggestedFileName: path.basename(target),
      mimeType: getMimeType(ext),
      isImportant: false,
      matchedTags: [],
      position: null,
      altText: `Image: ${path.basename(target)}`,
      width: null,
      height: null,
      detectedObjects: [],
      exportedPath: null,
      format: ext.toUpperCase(),
      metadata: null,
      extractedText: null,
      data: options.includeImageData ? data : null,
    };

    if (options.imageTags && options.imageTags.length > 0) {
      const lowerName = imageInfo.suggestedFileName.toLowerCase();
      for (const tag of options.imageTags) {
        if (lowerName.includes(tag.toLowerCase())) {
          imageInfo.isImportant = true;
          imageInfo.matchedTags.push(tag);
        }
      }
    }

    images.push(imageInfo);
  }

  return images;
}
