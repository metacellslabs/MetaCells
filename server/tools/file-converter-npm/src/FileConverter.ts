import * as fs from 'fs';
import * as path from 'path';
import {
  ConversionResult,
  ConversionOptions,
  ConversionError,
  ALL_SUPPORTED_EXTENSIONS,
  DOCUMENT_EXTENSIONS,
  IMAGE_EXTENSIONS,
  FileFormat,
} from './types';
import { convertExcel } from './converters/ExcelConverter';
import { convertDocx } from './converters/DocxConverter';
import { convertPdf } from './converters/PdfConverter';
import { convertPptx } from './converters/PptxConverter';
import { convertOdt } from './converters/OdtConverter';
import { convertEpub } from './converters/EpubConverter';
import { convertHtml } from './converters/HtmlConverter';
import { convertHtmlString } from './converters/HtmlConverter';
import { convertRtf } from './converters/RtfConverter';
import { convertImage } from './converters/ImageConverter';

export class FileConverter {
  static get supportedExtensions(): string[] {
    return [...ALL_SUPPORTED_EXTENSIONS];
  }

  static get documentExtensions(): string[] {
    return [...DOCUMENT_EXTENSIONS];
  }

  static get imageExtensions(): string[] {
    return [...IMAGE_EXTENSIONS];
  }

  static isSupported(filePath: string): boolean {
    const ext = path.extname(filePath).slice(1).toLowerCase();
    return ALL_SUPPORTED_EXTENSIONS.includes(ext);
  }

  static isImage(filePath: string): boolean {
    const ext = path.extname(filePath).slice(1).toLowerCase();
    return IMAGE_EXTENSIONS.includes(ext);
  }

  static isDocument(filePath: string): boolean {
    const ext = path.extname(filePath).slice(1).toLowerCase();
    return DOCUMENT_EXTENSIONS.includes(ext);
  }

  async convert(filePath: string, options: ConversionOptions = {}): Promise<ConversionResult> {
    // Resolve the path
    const resolvedPath = path.resolve(filePath);

    // Check if file exists
    if (!fs.existsSync(resolvedPath)) {
      throw new ConversionError(`File not found: ${resolvedPath}`, 'FILE_NOT_FOUND');
    }

    // Check read access
    try {
      fs.accessSync(resolvedPath, fs.constants.R_OK);
    } catch {
      throw new ConversionError(`Access denied: ${resolvedPath}`, 'ACCESS_DENIED');
    }

    const ext = path.extname(resolvedPath).slice(1).toLowerCase();

    if (!ALL_SUPPORTED_EXTENSIONS.includes(ext)) {
      throw new ConversionError(
        `Unsupported format: .${ext}. Supported formats: ${ALL_SUPPORTED_EXTENSIONS.join(', ')}`,
        'UNSUPPORTED_FORMAT',
      );
    }

    try {
      return await this.convertByFormat(resolvedPath, ext, options);
    } catch (error) {
      if (error instanceof ConversionError) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new ConversionError(`Conversion failed for ${path.basename(resolvedPath)}: ${message}`, 'CONVERSION_FAILED');
    }
  }

  private async convertByFormat(
    filePath: string,
    ext: string,
    options: ConversionOptions,
  ): Promise<ConversionResult> {
    switch (ext) {
      case FileFormat.XLSX:
      case FileFormat.XLS:
      case FileFormat.CSV:
      case FileFormat.TSV:
        return convertExcel(filePath, options);

      case FileFormat.DOCX:
        return convertDocx(filePath, options);

      case FileFormat.PDF:
        return convertPdf(filePath, options);

      case FileFormat.PPTX:
        return convertPptx(filePath, options);

      case FileFormat.ODT:
        return convertOdt(filePath, options);

      case FileFormat.EPUB:
        return convertEpub(filePath, options);

      case FileFormat.HTML:
      case FileFormat.HTM:
        return convertHtml(filePath, options);

      case FileFormat.RTF:
        return convertRtf(filePath, options);

      case FileFormat.PNG:
      case FileFormat.JPG:
      case FileFormat.JPEG:
      case FileFormat.TIFF:
      case FileFormat.TIF:
      case FileFormat.BMP:
      case FileFormat.GIF:
      case FileFormat.WEBP:
      case FileFormat.SVG:
        return convertImage(filePath, options);

      default:
        throw new ConversionError(`Unsupported format: .${ext}`, 'UNSUPPORTED_FORMAT');
    }
  }

  convertHTML(html: string): string {
    return convertHtmlString(html);
  }

  static convertHTML(html: string): string {
    return convertHtmlString(html);
  }

  static resultToJSON(result: ConversionResult): string {
    return JSON.stringify({
      fileName: result.fileName,
      markdown: result.markdown,
      suggestedName: result.suggestedName,
      images: result.images.map(img => ({
        ...img,
        data: img.data ? img.data.toString('base64') : null,
      })),
    }, null, 2);
  }

  static imagesToJSON(images: ConversionResult['images']): string {
    return JSON.stringify(images.map(img => ({
      ...img,
      data: img.data ? img.data.toString('base64') : null,
    })), null, 2);
  }
}
