import JSZip from 'jszip';
import { ConversionResult, ConversionOptions, ImageInfo } from '../types';
import { parseXml, getTextContent, CheerioAPI } from '../utils/xml';
import { formatTable, formatMarkdownResult, heading, bold, italic, getMimeType } from '../utils/markdown';
import * as fs from 'fs';
import * as path from 'path';

export async function convertPptx(filePath: string, options: ConversionOptions = {}): Promise<ConversionResult> {
  const buffer = fs.readFileSync(filePath);
  const zip = await JSZip.loadAsync(buffer);
  const fileName = path.basename(filePath);

  const parts: string[] = [];
  const images: ImageInfo[] = [];

  parts.push(heading(1, fileName));
  parts.push('');

  const slideOrder = await getSlideOrder(zip);

  for (let i = 0; i < slideOrder.length; i++) {
    const slidePath = slideOrder[i];
    const slideXml = await zip.file(slidePath)?.async('text');
    if (!slideXml) continue;

    const slideContent = parseSlide(slideXml, i + 1);
    parts.push(slideContent);
    parts.push('');
  }

  if (options.extractImages !== false) {
    const imgFiles = Object.keys(zip.files).filter(f =>
      f.match(/^ppt\/media\/.*\.(png|jpe?g|gif|bmp|tiff?|webp|emf|wmf|svg)$/i)
    );

    for (const imgPath of imgFiles) {
      const data = await zip.file(imgPath)!.async('nodebuffer');
      const ext = path.extname(imgPath).slice(1).toLowerCase();

      const imageInfo: ImageInfo = {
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
  }

  return {
    fileName,
    markdown: formatMarkdownResult(parts.join('\n')),
    images,
    suggestedName: fileName.replace(/\.[^.]+$/, '.md'),
  };
}

async function getSlideOrder(zip: JSZip): Promise<string[]> {
  const relsXml = await zip.file('ppt/_rels/presentation.xml.rels')?.async('text');
  if (!relsXml) {
    return Object.keys(zip.files)
      .filter(f => f.match(/^ppt\/slides\/slide\d+\.xml$/))
      .sort((a, b) => {
        const numA = parseInt(a.match(/slide(\d+)/)?.[1] || '0', 10);
        const numB = parseInt(b.match(/slide(\d+)/)?.[1] || '0', 10);
        return numA - numB;
      });
  }

  const $ = parseXml(relsXml);
  const slideRels: { target: string; rId: string }[] = [];

  $('Relationship').each((_: number, el: any) => {
    const type = $(el).attr('Type') || '';
    const target = $(el).attr('Target') || '';
    const rId = $(el).attr('Id') || '';

    if (type.includes('/slide') && !type.includes('Layout') && !type.includes('Master')) {
      slideRels.push({ target, rId });
    }
  });

  const presXml = await zip.file('ppt/presentation.xml')?.async('text');
  if (presXml) {
    const $pres = parseXml(presXml);
    const orderedIds: string[] = [];
    $pres('p\\:sldIdLst p\\:sldId').each((_: number, el: any) => {
      const rId = $pres(el).attr('r:id');
      if (rId) orderedIds.push(rId);
    });

    if (orderedIds.length > 0) {
      const rIdToTarget = new Map(slideRels.map(r => [r.rId, r.target]));
      return orderedIds
        .map(rId => {
          const target = rIdToTarget.get(rId);
          if (!target) return null;
          return target.startsWith('/') ? target.slice(1) : `ppt/${target}`;
        })
        .filter((t): t is string => t !== null);
    }
  }

  return slideRels
    .map(r => r.target.startsWith('/') ? r.target.slice(1) : `ppt/${r.target}`)
    .sort((a, b) => {
      const numA = parseInt(a.match(/slide(\d+)/)?.[1] || '0', 10);
      const numB = parseInt(b.match(/slide(\d+)/)?.[1] || '0', 10);
      return numA - numB;
    });
}

function parseSlide(slideXml: string, slideNumber: number): string {
  const $ = parseXml(slideXml);
  const parts: string[] = [];

  parts.push(heading(2, `Slide ${slideNumber}`));
  parts.push('');

  let isFirstText = true;

  $('p\\:sp, p\\:graphicFrame').each((_: number, shape: any) => {
    const tagName = shape.tagName || shape.name || '';

    if (tagName === 'p:graphicFrame') {
      const table = processSlideTable($(shape), $);
      if (table) {
        parts.push(table);
        parts.push('');
      }
      return;
    }

    const paragraphs: string[] = [];

    $(shape).find('a\\:p').each((__: number, p: any) => {
      const texts: string[] = [];

      $(p).find('a\\:r').each((___: number, run: any) => {
        const text = getTextContent($(run).find('a\\:t'), $);
        if (!text.trim()) return;

        const rPr = $(run).find('a\\:rPr');
        const isBoldAttr = rPr.attr('b');
        const isItalicAttr = rPr.attr('i');
        const isBoldFlag = isBoldAttr === '1' || isBoldAttr === 'true';
        const isItalicFlag = isItalicAttr === '1' || isItalicAttr === 'true';

        let formatted = text;
        if (isBoldFlag && isItalicFlag) {
          formatted = `***${text.trim()}***`;
        } else if (isBoldFlag) {
          formatted = bold(text);
        } else if (isItalicFlag) {
          formatted = italic(text);
        }

        texts.push(formatted);
      });

      const paraText = texts.join('').trim();
      if (paraText) {
        paragraphs.push(paraText);
      }
    });

    if (paragraphs.length === 0) return;

    if (isFirstText && paragraphs[0].length < 100) {
      parts.push(heading(3, paragraphs[0]));
      isFirstText = false;

      for (let i = 1; i < paragraphs.length; i++) {
        parts.push(`- ${paragraphs[i]}`);
      }
    } else {
      for (const para of paragraphs) {
        parts.push(`- ${para}`);
      }
    }

    parts.push('');
    isFirstText = false;
  });

  return parts.join('\n');
}

function processSlideTable(el: any, $: CheerioAPI): string | null {
  const rows: string[][] = [];

  el.find('a\\:tr').each((_: number, tr: any) => {
    const cells: string[] = [];
    $(tr).find('a\\:tc').each((__: number, tc: any) => {
      const texts: string[] = [];
      $(tc).find('a\\:p').each((___: number, p: any) => {
        const paraTexts: string[] = [];
        $(p).find('a\\:r a\\:t').each((____: number, t: any) => {
          paraTexts.push(getTextContent($(t), $));
        });
        texts.push(paraTexts.join(''));
      });
      cells.push(texts.join(' ').trim());
    });
    rows.push(cells);
  });

  if (rows.length === 0) return null;

  return formatTable(rows[0], rows.slice(1));
}
