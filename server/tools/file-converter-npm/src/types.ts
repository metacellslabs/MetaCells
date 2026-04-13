export interface ImageInfo {
  originalPath: string;
  suggestedFileName: string;
  mimeType: string | null;
  isImportant: boolean;
  matchedTags: string[];
  position: string | null;
  altText: string | null;
  width: number | null;
  height: number | null;
  detectedObjects: string[];
  exportedPath: string | null;
  format: string | null;
  metadata: ImageMetadata | null;
  extractedText: string | null;
  data: Buffer | null;
}

export interface ImageMetadata {
  colorSpace: string | null;
  hasAlpha: boolean | null;
  dpiWidth: number | null;
  dpiHeight: number | null;
  orientation: number | null;
  creationDate: string | null;
  modificationDate: string | null;
  cameraMake: string | null;
  cameraModel: string | null;
  software: string | null;
}

export interface ConversionResult {
  fileName: string;
  markdown: string;
  images: ImageInfo[];
  suggestedName: string;
}

export interface ConversionOptions {
  imageTags?: string[];
  extractImages?: boolean;
  includeImageData?: boolean;
}

export enum FileFormat {
  XLSX = 'xlsx',
  XLS = 'xls',
  DOCX = 'docx',
  ODT = 'odt',
  PDF = 'pdf',
  PPTX = 'pptx',
  RTF = 'rtf',
  EPUB = 'epub',
  HTML = 'html',
  HTM = 'htm',
  CSV = 'csv',
  TSV = 'tsv',
  PNG = 'png',
  JPG = 'jpg',
  JPEG = 'jpeg',
  TIFF = 'tiff',
  TIF = 'tif',
  BMP = 'bmp',
  GIF = 'gif',
  WEBP = 'webp',
  SVG = 'svg',
}

export const DOCUMENT_EXTENSIONS = [
  'xlsx', 'xls', 'docx', 'odt', 'pdf', 'pptx',
  'rtf', 'epub', 'html', 'htm', 'csv', 'tsv',
];

export const IMAGE_EXTENSIONS = [
  'png', 'jpg', 'jpeg', 'tiff', 'tif', 'bmp', 'gif', 'webp', 'svg',
];

export const ALL_SUPPORTED_EXTENSIONS = [...DOCUMENT_EXTENSIONS, ...IMAGE_EXTENSIONS];

export class ConversionError extends Error {
  constructor(
    message: string,
    public readonly code: 'UNSUPPORTED_FORMAT' | 'FILE_NOT_FOUND' | 'ACCESS_DENIED' | 'INVALID_FILE' | 'CONVERSION_FAILED',
  ) {
    super(message);
    this.name = 'ConversionError';
  }
}
