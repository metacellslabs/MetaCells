#!/usr/bin/env node

import { FileConverter } from './FileConverter';
import { ALL_SUPPORTED_EXTENSIONS, DOCUMENT_EXTENSIONS, IMAGE_EXTENSIONS } from './types';
import * as fs from 'fs';
import * as path from 'path';

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printUsage();
    process.exit(0);
  }

  if (args[0] === 'formats') {
    printFormats();
    process.exit(0);
  }

  const inputPath = args[0];
  let outputPath: string | null = null;
  let toStdout = false;
  let jsonOutput = false;
  let imagesJsonOutput = false;
  const imageTags: string[] = [];
  let includeImageData = false;

  for (let i = 1; i < args.length; i++) {
    switch (args[i]) {
      case '-o':
      case '--output':
        outputPath = args[++i];
        break;
      case '--stdout':
        toStdout = true;
        break;
      case '--json':
        jsonOutput = true;
        break;
      case '--images-json':
        imagesJsonOutput = true;
        break;
      case '-t':
      case '--tag':
        imageTags.push(args[++i]);
        break;
      case '--include-image-data':
        includeImageData = true;
        break;
    }
  }

  const converter = new FileConverter();

  try {
    const result = await converter.convert(inputPath, {
      imageTags,
      includeImageData,
    });

    if (jsonOutput) {
      const json = FileConverter.resultToJSON(result);
      if (toStdout || !outputPath) {
        process.stdout.write(json + '\n');
      } else {
        fs.writeFileSync(outputPath, json, 'utf-8');
        console.log(`JSON output written to: ${outputPath}`);
      }
    } else if (imagesJsonOutput) {
      const json = FileConverter.imagesToJSON(result.images);
      process.stdout.write(json + '\n');
    } else {
      if (toStdout || !outputPath) {
        process.stdout.write(result.markdown);
      } else {
        fs.writeFileSync(outputPath, result.markdown, 'utf-8');
        console.log(`Markdown written to: ${outputPath}`);
      }
    }

    if (!jsonOutput && result.images.length > 0 && !toStdout) {
      console.log(`Found ${result.images.length} image(s) in document.`);
      const important = result.images.filter(img => img.isImportant);
      if (important.length > 0) {
        console.log(`  ${important.length} image(s) matched tags: ${important.map(i => i.matchedTags.join(', ')).join('; ')}`);
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}`);
    process.exit(1);
  }
}

function printUsage(): void {
  console.log(`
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

Examples:
  file-converter report.xlsx
  file-converter document.docx -o output.md
  file-converter presentation.pptx --json -o result.json
  file-converter photo.png -t chart -t graph
  file-converter formats
`.trim());
}

function printFormats(): void {
  console.log('\nSupported formats:\n');
  console.log('  Documents:');
  for (const ext of DOCUMENT_EXTENSIONS) {
    console.log(`    .${ext}`);
  }
  console.log('\n  Images:');
  for (const ext of IMAGE_EXTENSIONS) {
    console.log(`    .${ext}`);
  }
  console.log('');
}

main();
