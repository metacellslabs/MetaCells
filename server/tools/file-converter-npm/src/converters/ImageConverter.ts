import { ConversionResult, ConversionOptions, ImageInfo, ImageMetadata } from '../types';
import { formatMarkdownResult, heading, getMimeType } from '../utils/markdown';
import * as fs from 'fs';
import * as path from 'path';

export async function convertImage(filePath: string, options: ConversionOptions = {}): Promise<ConversionResult> {
  const fileName = path.basename(filePath);
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const stat = fs.statSync(filePath);

  const parts: string[] = [];
  parts.push(heading(1, fileName));
  parts.push('');

  // Get image dimensions
  let width: number | null = null;
  let height: number | null = null;

  try {
    const imageSize = require('image-size');
    const dimensions = imageSize.imageSize(filePath);
    width = dimensions.width || null;
    height = dimensions.height || null;
  } catch {
    // image-size may not support all formats
  }

  // SVG: extract text content
  let extractedText: string | null = null;
  if (ext === 'svg') {
    try {
      const content = fs.readFileSync(filePath, 'utf-8');
      const textMatches = content.match(/<text[^>]*>([^<]+)<\/text>/gi);
      if (textMatches) {
        extractedText = textMatches
          .map(m => m.replace(/<[^>]+>/g, '').trim())
          .filter(t => t)
          .join('\n');
      }
    } catch {
      // Ignore SVG parsing errors
    }
  }

  parts.push('**File information:**');
  parts.push('');
  parts.push(`- **Format:** ${ext.toUpperCase()}`);
  parts.push(`- **Size:** ${formatFileSize(stat.size)}`);
  if (width && height) {
    parts.push(`- **Dimensions:** ${width} x ${height} px`);
  }
  parts.push(`- **MIME type:** ${getMimeType(ext) || 'unknown'}`);
  parts.push(`- **Modified:** ${stat.mtime.toISOString().split('T')[0]}`);
  parts.push('');

  if (extractedText) {
    parts.push(heading(2, 'Extracted text'));
    parts.push('');
    parts.push(extractedText);
    parts.push('');
  }

  const metadata: ImageMetadata = {
    colorSpace: null,
    hasAlpha: ext === 'png' || ext === 'webp' || ext === 'gif' || ext === 'svg' ? true : null,
    dpiWidth: null,
    dpiHeight: null,
    orientation: null,
    creationDate: stat.birthtime.toISOString(),
    modificationDate: stat.mtime.toISOString(),
    cameraMake: null,
    cameraModel: null,
    software: null,
  };

  const imageInfo: ImageInfo = {
    originalPath: filePath,
    suggestedFileName: fileName,
    mimeType: getMimeType(ext),
    isImportant: false,
    matchedTags: [],
    position: null,
    altText: fileName,
    width,
    height,
    detectedObjects: [],
    exportedPath: null,
    format: ext.toUpperCase(),
    metadata,
    extractedText,
    data: options.includeImageData ? fs.readFileSync(filePath) : null,
  };

  if (options.imageTags && options.imageTags.length > 0) {
    const lowerName = fileName.toLowerCase();
    for (const tag of options.imageTags) {
      if (lowerName.includes(tag.toLowerCase())) {
        imageInfo.isImportant = true;
        imageInfo.matchedTags.push(tag);
      }
    }
  }

  return {
    fileName,
    markdown: formatMarkdownResult(parts.join('\n')),
    images: [imageInfo],
    suggestedName: fileName.replace(/\.[^.]+$/, '.md'),
  };
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
