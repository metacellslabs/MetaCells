declare module 'pdf-parse' {
  export interface PdfParseInfo {
    Title?: string;
    [key: string]: unknown;
  }

  export interface PdfParseResult {
    text: string;
    info?: PdfParseInfo | null;
    [key: string]: unknown;
  }

  export interface PdfParseOptions {
    pagerender?: (pageData: any) => Promise<string> | string;
    max?: number;
    version?: string;
    [key: string]: unknown;
  }

  export default function pdfParse(
    dataBuffer: Buffer,
    options?: PdfParseOptions,
  ): Promise<PdfParseResult>;
}
