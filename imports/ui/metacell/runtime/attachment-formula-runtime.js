function parseNamedAttachmentFormula(rawValue) {
  var text = String(rawValue || '').trim();
  var match = /^\s*=\s*(PDF|DOCX|XLS|XSL|FILE)\s*\(\s*(["'])(.*?)\2/i.exec(text);
  if (!match) return null;
  return {
    kind: String(match[1] || '').toUpperCase(),
    name: String(match[3] || '').trim(),
  };
}

function parseDriveAttachmentFormula(rawValue) {
  var text = String(rawValue || '').trim();
  var match = /^\s*=\s*(DRIVE_FILE|GOOGLE_DRIVE_FILE)\s*\(/i.exec(text);
  if (!match) return null;
  return {
    kind: 'DRIVE_FILE',
    name: '',
  };
}

export function parseAttachmentFormula(rawValue) {
  return parseNamedAttachmentFormula(rawValue) || parseDriveAttachmentFormula(rawValue);
}

export function isAttachmentFormulaRaw(rawValue) {
  return !!parseAttachmentFormula(rawValue);
}

export function inferAttachmentFromFormulaRaw(rawValue) {
  var parsed = parseAttachmentFormula(rawValue);
  if (!parsed) return null;
  var kind = String(parsed.kind || '').toUpperCase();
  var name = String(parsed.name || '').trim();

  if (kind === 'PDF') {
    return {
      name: name || 'Attached file.pdf',
      type: 'application/pdf',
      generated: true,
      generatedAs: 'PDF',
      content: '',
      encoding: 'utf8',
    };
  }

  if (kind === 'DOCX') {
    return {
      name: name || 'Attached file.docx',
      type:
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      generated: true,
      generatedAs: 'DOCX_MD',
      content: '',
      encoding: 'utf8',
    };
  }

  if (kind === 'XLS' || kind === 'XSL') {
    return {
      name: name || 'Attached file.xlsx',
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      generated: true,
      generatedAs: 'XLSX',
      content: '',
      encoding: 'utf8',
    };
  }

  if (kind === 'DRIVE_FILE') {
    return {
      name: 'Attached file',
      type: 'application/octet-stream',
      generated: true,
      sourceConnectorId: 'google-drive',
      content: '',
      encoding: 'utf8',
    };
  }

  return {
    name: name || 'Attached file',
    type: 'application/octet-stream',
    generated: true,
    content: '',
    encoding: 'utf8',
  };
}
