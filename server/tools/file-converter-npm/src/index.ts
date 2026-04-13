export { FileConverter } from './FileConverter';
export {
  ConversionResult,
  ConversionOptions,
  ConversionError,
  ImageInfo,
  ImageMetadata,
  FileFormat,
  ALL_SUPPORTED_EXTENSIONS,
  DOCUMENT_EXTENSIONS,
  IMAGE_EXTENSIONS,
} from './types';

// Re-export individual converters for advanced usage
export { convertExcel } from './converters/ExcelConverter';
export { convertDocx } from './converters/DocxConverter';
export { convertPdf } from './converters/PdfConverter';
export { convertPptx } from './converters/PptxConverter';
export { convertOdt } from './converters/OdtConverter';
export { convertEpub } from './converters/EpubConverter';
export { convertHtml, convertHtmlString } from './converters/HtmlConverter';
export { convertRtf } from './converters/RtfConverter';
export { convertImage } from './converters/ImageConverter';
