import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from '../../../lib/app-error.js';
import { check, Match } from '../../../lib/check.js';
import { registerMethods } from '../../../lib/rpc.js';
import { TICKET_STATUSES } from '../../lib/cell-state.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, '..', '..', '..');
const TICKETS_NEW_DIR = path.join(APP_ROOT, 'tickets', 'new');
const MAX_PROBLEM_TEXT_LENGTH = 20000;
const MAX_STRING_LENGTH = 50000;
const MAX_ARRAY_LENGTH = 120;
const MAX_OBJECT_KEYS = 120;
const MAX_TICKET_BYTES = 1000 * 1000;

function normalizeText(value, maxLength = MAX_STRING_LENGTH) {
  return String(value == null ? '' : value).slice(0, maxLength);
}

function getContextUser(context) {
  var source = context && typeof context === 'object' ? context : {};
  var user = source.user && typeof source.user === 'object' ? source.user : null;
  var userId = normalizeText(source.userId || (user && (user.id || user._id)) || '', 200).trim();
  if (!userId && source.system !== true) {
    throw new AppError('auth-required', 'Sign in to create a ticket.');
  }
  return {
    id: userId,
    email: normalizeText(user && user.email, 320).trim(),
    name: normalizeText(user && user.name, 320).trim(),
    system: source.system === true,
  };
}

function sanitizeSegment(value) {
  return String(value || '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
}

function sanitizePayloadValue(value, depth) {
  if (value == null) return value;
  if (typeof value === 'string') return normalizeText(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    if (depth >= 8) return [];
    return value.slice(0, MAX_ARRAY_LENGTH).map(function (item) {
      return sanitizePayloadValue(item, depth + 1);
    });
  }
  if (typeof value === 'object') {
    if (depth >= 8) return {};
    var result = {};
    var keys = Object.keys(value).slice(0, MAX_OBJECT_KEYS);
    for (var i = 0; i < keys.length; i++) {
      var key = sanitizeSegment(keys[i]);
      if (!key) continue;
      result[key] = sanitizePayloadValue(value[keys[i]], depth + 1);
    }
    return result;
  }
  return normalizeText(value);
}

function buildTicketId(createdAt, activeCell) {
  var stamp = String(createdAt || new Date().toISOString())
    .replace(/[^0-9T]/g, '')
    .slice(0, 15);
  var cell = sanitizeSegment(
    String((activeCell && activeCell.sheetId) || '') +
      '_' +
      String((activeCell && activeCell.cellId) || ''),
  );
  var random =
    typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : crypto.randomBytes(6).toString('hex');
  return ['ticket', stamp, cell, random].filter(Boolean).join('-');
}

async function writeTicketFile(ticket) {
  await fs.mkdir(TICKETS_NEW_DIR, { recursive: true });
  var ticketId = String(ticket && ticket.ticketId ? ticket.ticketId : '');
  var fileName = sanitizeSegment(ticketId) + '.json';
  var filePath = path.join(TICKETS_NEW_DIR, fileName);
  var content = JSON.stringify(ticket, null, 2) + '\n';
  if (Buffer.byteLength(content, 'utf8') > MAX_TICKET_BYTES) {
    throw new AppError(
      'ticket-too-large',
      'Ticket payload is too large. Reduce captured cell state.',
      { statusCode: 413 },
    );
  }
  await fs.writeFile(filePath, content, { encoding: 'utf8', flag: 'wx' });
  return {
    fileName: fileName,
    filePath: filePath,
    relativePath: path.join('tickets', 'new', fileName),
  };
}

registerMethods({
  async 'tickets.createCellDebugTicket'(input) {
    check(input, Match.Maybe(Object));
    var source = input && typeof input === 'object' ? input : {};
    var problemText = normalizeText(
      source.problemText,
      MAX_PROBLEM_TEXT_LENGTH,
    ).trim();
    if (!problemText) {
      throw new AppError('ticket-problem-required', 'Describe the problem first.');
    }
    var user = getContextUser(this);
    var createdAt = new Date().toISOString();
    var activeCell =
      source.activeCell && typeof source.activeCell === 'object'
        ? sanitizePayloadValue(source.activeCell, 0)
        : {};
    var ticketId = buildTicketId(createdAt, activeCell);
    var ticket = {
      kind: 'metacells.cell-debug-ticket',
      ticketId: ticketId,
      status: TICKET_STATUSES.NEW,
      createdAt: createdAt,
      createdBy: user,
      problemText: problemText,
      sheetDocumentId: normalizeText(source.sheetDocumentId, 200).trim(),
      activeSheetId: normalizeText(source.activeSheetId, 200).trim(),
      visibleSheetId: normalizeText(source.visibleSheetId, 200).trim(),
      activeCell: activeCell,
      client: sanitizePayloadValue(source.client || {}, 0),
    };
    var file = await writeTicketFile(ticket);
    return {
      ticketId: ticketId,
      status: TICKET_STATUSES.NEW,
      relativePath: file.relativePath,
    };
  },
});
