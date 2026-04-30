import net from 'node:net';
import tls from 'node:tls';

import { AppError } from '../../../lib/app-error.js';

const SMTP_DEFAULT_TIMEOUT_MS = 30_000;

let emailSenderForTests = null;

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function envFlag(name, fallback = false) {
  const value = normalizeText(process.env[name]).toLowerCase();
  if (!value) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value);
}

function envInt(name, fallback) {
  const parsed = parseInt(normalizeText(process.env[name]), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getEmailDeliveryConfig() {
  const provider = normalizeText(process.env.METACELLS_EMAIL_PROVIDER || 'smtp').toLowerCase();
  return {
    enabled: envFlag('METACELLS_EMAIL_ENABLED', false),
    provider,
    from: normalizeText(process.env.METACELLS_EMAIL_FROM || 'MetaCells <notifications@metacells.dev>'),
    replyTo: normalizeText(process.env.METACELLS_EMAIL_REPLY_TO),
    smtp: {
      host: normalizeText(process.env.METACELLS_EMAIL_SMTP_HOST),
      port: envInt('METACELLS_EMAIL_SMTP_PORT', 587),
      user: normalizeText(process.env.METACELLS_EMAIL_SMTP_USER),
      password: normalizeText(process.env.METACELLS_EMAIL_SMTP_PASSWORD),
      secure: envFlag('METACELLS_EMAIL_SMTP_SECURE', false),
      startTls: envFlag('METACELLS_EMAIL_SMTP_STARTTLS', true),
      timeoutMs: envInt('METACELLS_EMAIL_SMTP_TIMEOUT_MS', SMTP_DEFAULT_TIMEOUT_MS),
    },
  };
}

export function setEmailSenderForTests(sender) {
  emailSenderForTests = typeof sender === 'function' ? sender : null;
}

function parseAddress(value) {
  const text = normalizeText(value);
  const match = /<([^<>]+)>/.exec(text);
  return normalizeText(match ? match[1] : text);
}

function sanitizeHeaderValue(value) {
  return normalizeText(value).replace(/[\r\n]+/g, ' ').slice(0, 1000);
}

function encodeBase64(value) {
  return Buffer.from(String(value || ''), 'utf8').toString('base64');
}

function buildMimeMessage({ from, replyTo, to, subject, text, html }) {
  const boundary = `metacells-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const headers = [
    `From: ${sanitizeHeaderValue(from)}`,
    `To: ${sanitizeHeaderValue(to)}`,
    `Subject: ${sanitizeHeaderValue(subject)}`,
    ...(replyTo ? [`Reply-To: ${sanitizeHeaderValue(replyTo)}`] : []),
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];
  return `${headers.join('\r\n')}\r\n\r\n` +
    `--${boundary}\r\n` +
    'Content-Type: text/plain; charset=utf-8\r\n' +
    'Content-Transfer-Encoding: base64\r\n\r\n' +
    `${encodeBase64(text)}\r\n` +
    `--${boundary}\r\n` +
    'Content-Type: text/html; charset=utf-8\r\n' +
    'Content-Transfer-Encoding: base64\r\n\r\n' +
    `${encodeBase64(html)}\r\n` +
    `--${boundary}--\r\n`;
}

function createSmtpClient(config) {
  const smtp = config.smtp || {};
  let socket = smtp.secure
    ? tls.connect({
      host: smtp.host,
      port: smtp.port,
      servername: smtp.host,
    })
    : net.connect({
      host: smtp.host,
      port: smtp.port,
    });
  let buffer = '';
  const pending = [];
  const completedResponses = [];

  function rejectPending(error) {
    while (pending.length) pending.shift().reject(error);
  }

  function handleData(chunk) {
    buffer += chunk.toString('utf8');
    let index = buffer.indexOf('\n');
    while (index !== -1) {
      const line = buffer.slice(0, index + 1);
      buffer = buffer.slice(index + 1);
      const waiter = pending[0];
      if (waiter) waiter.lines.push(line);
      const complete = /^\d{3}\s/.test(line);
      if (waiter && complete) {
        pending.shift();
        waiter.resolve(waiter.lines.join(''));
      } else if (!waiter && complete) {
        completedResponses.push(line);
      }
      index = buffer.indexOf('\n');
    }
  }

  function attachSocket(nextSocket) {
    socket = nextSocket;
    socket.setTimeout(Math.max(1000, Number(smtp.timeoutMs) || SMTP_DEFAULT_TIMEOUT_MS));
    socket.on('data', handleData);
    socket.on('error', rejectPending);
    socket.on('timeout', () => {
      const error = new Error('SMTP request timed out');
      socket.destroy(error);
      rejectPending(error);
    });
  }

  attachSocket(socket);

  function readResponse() {
    if (completedResponses.length) {
      return Promise.resolve(completedResponses.shift());
    }
    return new Promise((resolve, reject) => {
      pending.push({ resolve, reject, lines: [] });
    });
  }

  function writeLine(line) {
    socket.write(`${line}\r\n`);
    return readResponse();
  }

  function close() {
    socket.end();
  }

  async function startTls() {
    socket.removeListener('data', handleData);
    socket.removeListener('error', rejectPending);
    const upgraded = await new Promise((resolve, reject) => {
      const nextSocket = tls.connect({
        socket,
        servername: smtp.host,
      }, () => resolve(nextSocket));
      nextSocket.once('error', reject);
    });
    buffer = '';
    attachSocket(upgraded);
  }

  return {
    get socket() {
      return socket;
    },
    readResponse,
    writeLine,
    close,
    startTls,
  };
}

function assertSmtpCode(response, expectedCodes, label) {
  const code = parseInt(String(response || '').slice(0, 3), 10);
  if (!expectedCodes.includes(code)) {
    throw new AppError(
      'email-smtp-request-failed',
      `${label} failed with SMTP ${Number.isFinite(code) ? code : 'unknown'}.`,
    );
  }
}

async function sendViaSmtp(message, config) {
  const smtp = config.smtp || {};
  if (!smtp.host) {
    throw new AppError('email-smtp-host-required', 'METACELLS_EMAIL_SMTP_HOST is required.');
  }
  const fromAddress = parseAddress(config.from);
  const toAddress = parseAddress(message.to);
  if (!fromAddress || !toAddress) {
    throw new AppError('email-address-invalid', 'Email sender and recipient are required.');
  }
  const client = createSmtpClient(config);
  try {
    assertSmtpCode(await client.readResponse(), [220], 'SMTP connect');
    assertSmtpCode(await client.writeLine(`EHLO ${smtp.host || 'metacells.local'}`), [250], 'SMTP EHLO');
    if (!smtp.secure && smtp.startTls) {
      assertSmtpCode(await client.writeLine('STARTTLS'), [220], 'SMTP STARTTLS');
      await client.startTls();
      assertSmtpCode(await client.writeLine(`EHLO ${smtp.host || 'metacells.local'}`), [250], 'SMTP EHLO after STARTTLS');
    }
    if (smtp.user || smtp.password) {
      assertSmtpCode(await client.writeLine('AUTH LOGIN'), [334], 'SMTP AUTH');
      assertSmtpCode(await client.writeLine(encodeBase64(smtp.user)), [334], 'SMTP username');
      assertSmtpCode(await client.writeLine(encodeBase64(smtp.password)), [235], 'SMTP password');
    }
    assertSmtpCode(await client.writeLine(`MAIL FROM:<${fromAddress}>`), [250], 'SMTP MAIL FROM');
    assertSmtpCode(await client.writeLine(`RCPT TO:<${toAddress}>`), [250, 251], 'SMTP RCPT TO');
    assertSmtpCode(await client.writeLine('DATA'), [354], 'SMTP DATA');
    const mime = buildMimeMessage({
      from: config.from,
      replyTo: config.replyTo,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    client.socket.write(`${mime.replace(/\r?\n\./g, '\r\n..')}\r\n.\r\n`);
    assertSmtpCode(await client.readResponse(), [250], 'SMTP message');
    await client.writeLine('QUIT').catch(() => null);
    return { provider: 'smtp', providerMessageId: '' };
  } finally {
    client.close();
  }
}

export async function sendRenderedEmail(message, options = {}) {
  const config = options.config || getEmailDeliveryConfig();
  if (emailSenderForTests) {
    return emailSenderForTests(message, config);
  }
  if (!config.enabled) {
    return { provider: config.provider, skipped: true, reason: 'email-disabled' };
  }
  if (config.provider !== 'smtp') {
    throw new AppError('email-provider-unsupported', `Email provider ${config.provider} is not supported.`);
  }
  return sendViaSmtp(message, config);
}
