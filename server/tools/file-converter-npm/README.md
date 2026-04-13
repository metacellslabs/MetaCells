# file-converter-md

A universal file-to-Markdown converter for Node.js. Converts documents and images of various formats into clean, well-structured Markdown text. Works on all platforms (macOS, Linux, Windows) with no native dependencies.

## Supported Formats

### Documents

| Format | Extensions | Features |
|--------|-----------|----------|
| Excel | `.xlsx`, `.xls` | Multi-sheet support, tables, dates, currency, percentages, formulas, images |
| Word | `.docx` | Headings, bold/italic, ordered and unordered lists, tables, images |
| PDF | `.pdf` | Page-by-page extraction, heading detection, hyphenation handling |
| PowerPoint | `.pptx` | Slide ordering, titles, bullet points, tables, images |
| OpenDocument | `.odt` | Style inheritance, headings, nested lists, tables, links |
| EPUB | `.epub` | Reading order from spine, chapters, headings, lists, blockquotes, tables |
| HTML | `.html`, `.htm` | Semantic sections, headings, lists, tables, links, code blocks, blockquotes |
| RTF | `.rtf` | Bold/italic, paragraphs, bullets, Unicode characters |
| CSV | `.csv` | Quoted fields, multi-line cells, embedded commas |
| TSV | `.tsv` | Tab-separated values with proper escaping |

### Images

| Format | Extensions |
|--------|-----------|
| PNG | `.png` |
| JPEG | `.jpg`, `.jpeg` |
| TIFF | `.tiff`, `.tif` |
| BMP | `.bmp` |
| GIF | `.gif` |
| WebP | `.webp` |
| SVG | `.svg` (with text extraction) |

## Installation

```bash
npm install file-converter-md
```

Or install globally to use the CLI:

```bash
npm install -g file-converter-md
```

## Quick Start

### As a Library

```typescript
import { FileConverter } from 'file-converter-md';

const converter = new FileConverter();

// Convert any supported file to Markdown
const result = await converter.convert('report.xlsx');
console.log(result.markdown);
console.log(result.images); // extracted image metadata
```

### From the Command Line

```bash
# Convert and print to stdout
file-converter report.xlsx

# Save to a file
file-converter document.docx -o output.md

# Output as JSON (includes image metadata)
file-converter presentation.pptx --json
```

## API Reference

### `FileConverter`

The main class for converting files.

#### `converter.convert(filePath, options?)`

Converts a file to Markdown.

**Parameters:**

| Parameter | Type | Description |
|-----------|------|-------------|
| `filePath` | `string` | Path to the file to convert |
| `options` | `ConversionOptions` | Optional settings (see below) |

**Returns:** `Promise<ConversionResult>`

```typescript
const converter = new FileConverter();
const result = await converter.convert('/path/to/document.docx', {
  imageTags: ['chart', 'graph'],
  extractImages: true,
  includeImageData: false,
});
```

#### `ConversionOptions`

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `imageTags` | `string[]` | `[]` | Tag images whose filenames contain these keywords as "important" |
| `extractImages` | `boolean` | `true` | Whether to extract image metadata from documents |
| `includeImageData` | `boolean` | `false` | Whether to include raw image data (Buffer) in results |

#### `ConversionResult`

| Field | Type | Description |
|-------|------|-------------|
| `fileName` | `string` | Original filename |
| `markdown` | `string` | Converted Markdown content |
| `images` | `ImageInfo[]` | Metadata for images found in the document |
| `suggestedName` | `string` | Suggested output filename (e.g., `report.md`) |

#### `ImageInfo`

| Field | Type | Description |
|-------|------|-------------|
| `originalPath` | `string` | Path within the document archive |
| `suggestedFileName` | `string` | Suggested filename for export |
| `mimeType` | `string \| null` | MIME type (e.g., `image/png`) |
| `isImportant` | `boolean` | Whether the image matched any tags |
| `matchedTags` | `string[]` | Which tags matched |
| `width` | `number \| null` | Width in pixels |
| `height` | `number \| null` | Height in pixels |
| `format` | `string \| null` | Format name (PNG, JPEG, etc.) |
| `data` | `Buffer \| null` | Raw image data (if `includeImageData` is true) |

### Static Methods

#### `FileConverter.isSupported(filePath)`

Returns `true` if the file extension is supported.

```typescript
FileConverter.isSupported('report.xlsx');  // true
FileConverter.isSupported('data.xyz');     // false
```

#### `FileConverter.isImage(filePath)`

Returns `true` if the file is a supported image format.

```typescript
FileConverter.isImage('photo.png');   // true
FileConverter.isImage('doc.pdf');     // false
```

#### `FileConverter.isDocument(filePath)`

Returns `true` if the file is a supported document format.

```typescript
FileConverter.isDocument('doc.pdf');    // true
FileConverter.isDocument('photo.png'); // false
```

#### `FileConverter.convertHTML(html)`

Converts an HTML string directly to Markdown without reading from a file.

```typescript
const md = FileConverter.convertHTML('<h1>Title</h1><p>Hello <strong>world</strong></p>');
// # Title\n\nHello **world**
```

#### `FileConverter.resultToJSON(result)`

Serializes a `ConversionResult` to a JSON string. Image data is base64-encoded.

```typescript
const json = FileConverter.resultToJSON(result);
fs.writeFileSync('output.json', json);
```

#### `FileConverter.imagesToJSON(images)`

Serializes an array of `ImageInfo` to a JSON string.

#### `FileConverter.supportedExtensions`

Returns an array of all supported file extensions.

#### `FileConverter.documentExtensions`

Returns an array of supported document extensions.

#### `FileConverter.imageExtensions`

Returns an array of supported image extensions.

### Individual Converters

For advanced use cases, individual converter functions are also exported:

```typescript
import {
  convertExcel,
  convertDocx,
  convertPdf,
  convertPptx,
  convertOdt,
  convertEpub,
  convertHtml,
  convertHtmlString,
  convertRtf,
  convertImage,
} from 'file-converter-md';

// Each accepts (filePath, options?) and returns Promise<ConversionResult>
const result = await convertPdf('/path/to/document.pdf');
```

### Error Handling

The library throws `ConversionError` with descriptive error codes:

```typescript
import { FileConverter, ConversionError } from 'file-converter-md';

const converter = new FileConverter();

try {
  await converter.convert('unknown.xyz');
} catch (error) {
  if (error instanceof ConversionError) {
    console.error(error.code);    // 'UNSUPPORTED_FORMAT'
    console.error(error.message); // 'Unsupported format: .xyz. Supported formats: ...'
  }
}
```

| Error Code | Description |
|------------|-------------|
| `UNSUPPORTED_FORMAT` | File extension is not supported |
| `FILE_NOT_FOUND` | File does not exist at the given path |
| `ACCESS_DENIED` | Insufficient permissions to read the file |
| `INVALID_FILE` | File is corrupt or not a valid format |
| `CONVERSION_FAILED` | Conversion error (e.g., malformed document) |

## CLI Reference

```
file-converter - Convert files to Markdown

Usage:
  file-converter <input-file> [options]
  file-converter formats

Options:
  -o, --output <file>      Write output to a file
  --stdout                 Print to stdout (default if no -o)
  --json                   Output full JSON (markdown + images)
  --images-json            Output images metadata as JSON
  -t, --tag <tag>          Filter images by tag (can be repeated)
  --include-image-data     Include base64 image data in JSON output
  -h, --help               Show this help message
```

### Examples

Convert a Word document to Markdown:

```bash
file-converter report.docx -o report.md
```

Convert an Excel spreadsheet and print to stdout:

```bash
file-converter data.xlsx
```

Get the full conversion result as JSON:

```bash
file-converter presentation.pptx --json -o result.json
```

Filter images by tags:

```bash
file-converter document.docx -t chart -t diagram --json
```

List all supported formats:

```bash
file-converter formats
```

## Conversion Details

### Excel (.xlsx, .xls)

- Each sheet becomes a separate section with a `## Sheet Name` heading
- Data is rendered as Markdown tables with aligned columns
- Dates are formatted as `YYYY-MM-DD`
- Percentages are displayed with `%` suffix (e.g., `35.8%`)
- Currency values include the symbol and thousands separators (e.g., `$1,250,000`)
- Single-column sheets are rendered as plain text instead of a table
- Embedded images are extracted with metadata

### Word (.docx)

- Headings are detected via outline levels in styles (H1-H6)
- Bold and italic formatting is preserved
- Ordered and unordered lists with indentation
- Tables are converted to Markdown tables
- Images are extracted from the document archive

### PDF

- Text is extracted page by page, separated by `---` dividers
- All-caps short lines are detected as headings
- Lines ending with a colon are treated as section headers
- Hyphenated line breaks are joined automatically

### PowerPoint (.pptx)

- Slides follow the presentation's defined order
- The first short text on each slide is treated as a title (`### heading`)
- Remaining content is rendered as bullet points
- Tables within slides are converted to Markdown tables

### OpenDocument (.odt)

- Styles are resolved through parent chain inheritance
- Headings, bold, italic, nested lists, and tables are supported
- Special characters (tabs, non-breaking spaces, line breaks) are handled

### EPUB

- Chapters are read in spine order from `content.opf`
- Book title is extracted from Dublin Core metadata
- Each chapter is separated by `---` dividers
- XHTML content is converted with full formatting support

### HTML

- Semantic elements (`<main>`, `<article>`) are prioritized
- Navigation, footer, and sidebar sections are skipped
- Code blocks preserve language annotations
- Hidden elements are excluded
- Definition lists, figures, and details/summary are supported

### RTF

- Bold and italic formatting via `\b` and `\i` control words
- Unicode characters via `\u` sequences
- Smart quotes, em/en dashes, and bullet points
- Paragraph and line break handling

### CSV / TSV

- RFC 4180-compliant CSV parsing
- Handles quoted fields, embedded delimiters, escaped quotes, and multi-line cells
- TSV uses tab as the delimiter

### Images

- Dimensions are detected automatically
- File metadata (size, format, modification date) is included
- SVG files have their text content extracted
- MIME types are resolved from extensions

## Dependencies

All dependencies are pure JavaScript with no native bindings:

| Package | Purpose |
|---------|---------|
| [jszip](https://www.npmjs.com/package/jszip) | Reading ZIP-based document formats (DOCX, PPTX, ODT, EPUB) |
| [exceljs](https://www.npmjs.com/package/exceljs) | Excel file parsing with formatting support |
| [pdf-parse](https://www.npmjs.com/package/pdf-parse) | PDF text extraction |
| [cheerio](https://www.npmjs.com/package/cheerio) | HTML and XML parsing |
| [image-size](https://www.npmjs.com/package/image-size) | Image dimension detection |

## Requirements

- Node.js 18.0.0 or later

## License

MIT
