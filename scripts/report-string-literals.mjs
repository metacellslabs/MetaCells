import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const rootDir = process.cwd();
const scanRoots = ['imports', 'lib', 'client', 'scripts', 'tests'];
const extensions = new Set(['.js', '.jsx', '.mjs', '.ts', '.tsx']);
const maxRowsArgIndex = process.argv.indexOf('--top');
const maxRows =
  maxRowsArgIndex >= 0 ? Math.max(1, Number(process.argv[maxRowsArgIndex + 1]) || 200) : 200;
const candidatesOnly = process.argv.includes('--candidates');

function listFiles(dir) {
  const output = [];
  if (!fs.existsSync(dir)) return output;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === 'node_modules' ||
      entry.name === '.meteor' ||
      entry.name === 'build' ||
      entry.name === 'dist'
    ) {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      output.push(...listFiles(fullPath));
      continue;
    }
    if (extensions.has(path.extname(entry.name))) output.push(fullPath);
  }
  return output;
}

function lineOf(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function contextFor(node) {
  const parent = node.parent;
  if (!parent) return '';
  if (ts.isImportDeclaration(parent)) return 'import';
  if (ts.isPropertyAssignment(parent) && parent.initializer === node) {
    return `property:${parent.name.getText()}`;
  }
  if (ts.isJsxAttribute(parent)) return `jsx:${parent.name.getText()}`;
  if (ts.isBinaryExpression(parent)) {
    return `binary:${parent.left.getText().slice(-48)} ${parent.operatorToken.getText()} ?`;
  }
  if (ts.isCallExpression(parent)) {
    return `call:${parent.expression.getText().slice(-64)}`;
  }
  return ts.SyntaxKind[parent.kind] || '';
}

function isLogicalCandidate(text, contexts) {
  if (!contexts.size) return false;
  if (!/^(|[a-z][a-z0-9_-]*|[A-Z][A-Z0-9_]*|#[A-Z_!]+)$/.test(text)) return false;
  if (/^(?:function|object|string|number|boolean|undefined|true|false)$/.test(text)) return false;
  if (/^(?:GET|POST|PUT|PATCH|DELETE|Content-Type|utf8|base64)$/.test(text)) return false;
  if (/^(?:A|B|C|D|E|F|G|H)\d+$/.test(text)) return false;
  const contextText = Array.from(contexts).join(' ');
  return /property:(?:state|status|kind|type|mode|role|tone|reason|lifecycle|authState|outcome|source|targetType|provider|capability|severity)|binary:|ArrayLiteralExpression|ConditionalExpression/.test(
    contextText,
  );
}

const files = scanRoots.flatMap((root) => listFiles(path.join(rootDir, root)));
const rowsByLiteral = new Map();

for (const file of files) {
  const source = fs.readFileSync(file, 'utf8');
  const scriptKind = file.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : file.endsWith('.ts')
      ? ts.ScriptKind.TS
      : file.endsWith('.jsx')
        ? ts.ScriptKind.JSX
        : ts.ScriptKind.JS;
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind);

  function visit(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const text = node.text;
      if (!rowsByLiteral.has(text)) {
        rowsByLiteral.set(text, {
          text,
          count: 0,
          files: new Set(),
          contexts: new Set(),
          samples: [],
        });
      }
      const row = rowsByLiteral.get(text);
      const relative = path.relative(rootDir, file);
      row.count += 1;
      row.files.add(relative);
      const context = contextFor(node);
      row.contexts.add(context);
      if (row.samples.length < 5) {
        row.samples.push(`${relative}:${lineOf(sourceFile, node)}:${context}`);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
}

const rows = Array.from(rowsByLiteral.values())
  .filter((row) => !candidatesOnly || isLogicalCandidate(row.text, row.contexts))
  .sort((left, right) => right.count - left.count || left.text.localeCompare(right.text));

console.log(['count', 'files', 'literal', 'samples'].join('\t'));
for (const row of rows.slice(0, maxRows)) {
  console.log([
    row.count,
    row.files.size,
    JSON.stringify(row.text),
    row.samples.join(' | '),
  ].join('\t'));
}
