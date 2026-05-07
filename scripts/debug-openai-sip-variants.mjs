import tls from 'node:tls';
import { randomBytes, randomUUID } from 'node:crypto';

const DEFAULT_HOST = 'sip.api.openai.com';
const DEFAULT_PORT = 5061;
const DEFAULT_LOCAL_HOST = 'sip.metacells.dev';
const DEFAULT_PROJECT_ID = parseProjectId(
  process.env.OPENAI_SIP_PROJECT_ID ||
    process.env.OPENAI_PROJECT_ID ||
    process.env.OPENAI_SIP_DESTINATION_URI ||
    '',
);

function parseArgs(argv) {
  const args = {
    host: process.env.OPENAI_SIP_HOST || DEFAULT_HOST,
    port: Number(process.env.OPENAI_SIP_PORT || DEFAULT_PORT),
    projectId: DEFAULT_PROJECT_ID,
    localHost: process.env.OPENAI_SIP_LOCAL_HOST || DEFAULT_LOCAL_HOST,
    token: process.env.OPENAI_SIP_TEST_TOKEN || `mca-test-${Date.now()}`,
    timeoutMs: Number(process.env.OPENAI_SIP_TEST_TIMEOUT_MS || 9000),
    delayMs: Number(process.env.OPENAI_SIP_TEST_DELAY_MS || 750),
    limit: 0,
    only: '',
    verbose: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    const next = argv[index + 1];
    if (item === '--project-id') {
      args.projectId = parseProjectId(next || '');
      index += 1;
    } else if (item === '--host') {
      args.host = next || args.host;
      index += 1;
    } else if (item === '--port') {
      args.port = Number(next || args.port);
      index += 1;
    } else if (item === '--local-host') {
      args.localHost = next || args.localHost;
      index += 1;
    } else if (item === '--token') {
      args.token = next || args.token;
      index += 1;
    } else if (item === '--timeout-ms') {
      args.timeoutMs = Number(next || args.timeoutMs);
      index += 1;
    } else if (item === '--delay-ms') {
      args.delayMs = Number(next || args.delayMs);
      index += 1;
    } else if (item === '--limit') {
      args.limit = Number(next || 0);
      index += 1;
    } else if (item === '--only') {
      args.only = next || '';
      index += 1;
    } else if (item === '--verbose') {
      args.verbose = true;
    } else if (item === '--help' || item === '-h') {
      args.help = true;
    }
  }

  return args;
}

function parseProjectId(value) {
  const source = String(value || '').trim();
  if (!source) return '';
  const match = source.match(/proj_[A-Za-z0-9_-]+/);
  return match ? match[0] : source;
}

function printHelp() {
  console.log(`Usage:
  node scripts/debug-openai-sip-variants.mjs --project-id proj_... [options]

Options:
  --host sip.api.openai.com
  --port 5061
  --local-host sip.metacells.dev
  --token mca-test-token
  --timeout-ms 9000
  --delay-ms 750
  --limit 4
  --only name-fragment
  --verbose

The script sends raw SIP INVITE variants over TLS and prints OpenAI SIP statuses.
It does not use an OpenAI API key.`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function byteLength(value) {
  return Buffer.byteLength(String(value || ''), 'utf8');
}

function makeSdp({ localIp = '203.0.113.10', port = 40000, codec = 'pcmu-pcma' }) {
  const cryptoKey = randomBytes(30).toString('base64');
  const codecs = {
    'pcmu-pcma': [
      'm=audio ' + port + ' RTP/AVP 0 8 101',
      'a=rtpmap:0 PCMU/8000',
      'a=rtpmap:8 PCMA/8000',
      'a=rtpmap:101 telephone-event/8000',
      'a=fmtp:101 0-16',
    ],
    'pcma-pcmu-opus': [
      'm=audio ' + port + ' RTP/AVP 8 0 111 101',
      'a=rtpmap:8 PCMA/8000',
      'a=rtpmap:0 PCMU/8000',
      'a=rtpmap:111 opus/48000/2',
      'a=fmtp:111 useinbandfec=1',
      'a=rtpmap:101 telephone-event/8000',
      'a=fmtp:101 0-16',
    ],
    opus: [
      'm=audio ' + port + ' RTP/AVP 111 101',
      'a=rtpmap:111 opus/48000/2',
      'a=fmtp:111 useinbandfec=1',
      'a=rtpmap:101 telephone-event/8000',
      'a=fmtp:101 0-16',
    ],
    pcma: [
      'm=audio ' + port + ' RTP/AVP 8 101',
      'a=rtpmap:8 PCMA/8000',
      'a=rtpmap:101 telephone-event/8000',
      'a=fmtp:101 0-16',
    ],
    'srtp-pcmu-pcma': [
      'm=audio ' + port + ' RTP/SAVP 0 8 101',
      `a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:${cryptoKey}`,
      'a=rtpmap:0 PCMU/8000',
      'a=rtpmap:8 PCMA/8000',
      'a=rtpmap:101 telephone-event/8000',
      'a=fmtp:101 0-16',
    ],
    'srtp-opus-pcmu-pcma': [
      'm=audio ' + port + ' RTP/SAVP 111 0 8 101',
      `a=crypto:1 AES_CM_128_HMAC_SHA1_80 inline:${cryptoKey}`,
      'a=rtpmap:111 opus/48000/2',
      'a=fmtp:111 useinbandfec=1',
      'a=rtpmap:0 PCMU/8000',
      'a=rtpmap:8 PCMA/8000',
      'a=rtpmap:101 telephone-event/8000',
      'a=fmtp:101 0-16',
    ],
  };

  const mediaLines = codecs[codec] || codecs['pcmu-pcma'];
  return [
    'v=0',
    `o=metacells ${Date.now()} ${Date.now()} IN IP4 ${localIp}`,
    's=MetaCells SIP test',
    `c=IN IP4 ${localIp}`,
    't=0 0',
    ...mediaLines,
    'a=ptime:20',
    'a=maxptime:20',
    'a=sendrecv',
    '',
  ].join('\r\n');
}

function makeVariants() {
  return [
    {
      name: 'clean-uri-transport-contact-pcmu-pcma',
      ruriTransport: true,
      toTransport: true,
      contactProject: true,
      from: 'metacells',
      xHeaders: 'forum-metacells',
      codec: 'pcmu-pcma',
    },
    {
      name: 'clean-uri-no-transport-pcmu-pcma',
      ruriTransport: false,
      toTransport: false,
      contactProject: true,
      from: 'metacells',
      xHeaders: 'forum-metacells',
      codec: 'pcmu-pcma',
    },
    {
      name: 'clean-uri-opus',
      ruriTransport: true,
      toTransport: true,
      contactProject: true,
      from: 'metacells',
      xHeaders: 'forum-metacells',
      codec: 'opus',
    },
    {
      name: 'clean-uri-pcma',
      ruriTransport: true,
      toTransport: true,
      contactProject: true,
      from: 'metacells',
      xHeaders: 'forum-metacells',
      codec: 'pcma',
    },
    {
      name: 'clean-uri-zadarma-like-codecs',
      ruriTransport: true,
      toTransport: true,
      contactProject: true,
      from: 'metacells',
      xHeaders: 'forum-metacells',
      codec: 'pcma-pcmu-opus',
    },
    {
      name: 'contact-local-metacells',
      ruriTransport: true,
      toTransport: true,
      contactProject: false,
      from: 'metacells',
      xHeaders: 'forum-metacells',
      codec: 'pcmu-pcma',
    },
    {
      name: 'from-caller-number',
      ruriTransport: true,
      toTransport: true,
      contactProject: true,
      from: 'caller',
      xHeaders: 'forum-metacells',
      codec: 'pcmu-pcma',
    },
    {
      name: 'no-x-headers',
      ruriTransport: true,
      toTransport: true,
      contactProject: true,
      from: 'metacells',
      xHeaders: false,
      codec: 'pcmu-pcma',
    },
    {
      name: 'forum-x-simple-values',
      ruriTransport: true,
      toTransport: true,
      contactProject: true,
      from: 'metacells',
      xHeaders: 'forum-simple',
      codec: 'pcmu-pcma',
    },
    {
      name: 'forum-x-callid-sip-session-simple',
      ruriTransport: true,
      toTransport: true,
      contactProject: true,
      from: 'metacells',
      xHeaders: 'forum-callid-sip',
      codec: 'pcmu-pcma',
    },
    {
      name: 'forum-x-hyphen-call-id',
      ruriTransport: true,
      toTransport: true,
      contactProject: true,
      from: 'metacells',
      xHeaders: 'forum-hyphen-call-id',
      codec: 'pcmu-pcma',
    },
    {
      name: 'twilio-like-e164-contact-local-srtp',
      ruriTransport: true,
      toTransport: true,
      contactProject: false,
      from: 'caller',
      xHeaders: 'forum-simple',
      codec: 'srtp-pcmu-pcma',
      pAssertedIdentity: true,
    },
    {
      name: 'twilio-like-e164-contact-project-srtp',
      ruriTransport: true,
      toTransport: true,
      contactProject: true,
      from: 'caller',
      xHeaders: 'forum-simple',
      codec: 'srtp-pcmu-pcma',
      pAssertedIdentity: true,
    },
    {
      name: 'twilio-like-opus-srtp',
      ruriTransport: true,
      toTransport: true,
      contactProject: false,
      from: 'caller',
      xHeaders: 'forum-simple',
      codec: 'srtp-opus-pcmu-pcma',
      pAssertedIdentity: true,
    },
    {
      name: 'twilio-like-srtp-no-x',
      ruriTransport: true,
      toTransport: true,
      contactProject: false,
      from: 'caller',
      xHeaders: false,
      codec: 'srtp-pcmu-pcma',
      pAssertedIdentity: true,
    },
    {
      name: 'twilio-like-srtp-hyphen-x',
      ruriTransport: true,
      toTransport: true,
      contactProject: false,
      from: 'caller',
      xHeaders: 'forum-hyphen-call-id',
      codec: 'srtp-pcmu-pcma',
      pAssertedIdentity: true,
    },
  ];
}

function buildInvite(args, variant) {
  const projectId = args.projectId;
  const branch = `z9hG4bK-${randomUUID().replaceAll('-', '')}`;
  const tag = randomUUID().replaceAll('-', '').slice(0, 12);
  const callId = `metacells-${Date.now()}-${randomUUID().slice(0, 8)}@${args.localHost}`;
  const ruri = `sip:${projectId}@${args.host}${variant.ruriTransport ? ';transport=tls' : ''}`;
  const toUri = `sip:${projectId}@${args.host}${variant.toTransport ? ';transport=tls' : ''}`;
  const contactUri = variant.contactProject
    ? `sip:${projectId}@${args.host};transport=tls`
    : `sip:metacells@${args.localHost};transport=tls`;
  const fromUri = variant.from === 'caller'
    ? `sip:+358406214516@${args.localHost}`
    : `sip:metacells@${args.localHost}`;
  const sdp = makeSdp({ codec: variant.codec });
  const headers = [
    `INVITE ${ruri} SIP/2.0`,
    `Via: SIP/2.0/TLS ${args.localHost}:5061;branch=${branch};rport`,
    'Max-Forwards: 70',
    `From: <${fromUri}>;tag=${tag}`,
    `To: <${toUri}>`,
    `Call-ID: ${callId}`,
    'CSeq: 1 INVITE',
    `Contact: <${contactUri}>`,
    'User-Agent: MetaCells SIP variant tester',
    'Allow: INVITE, ACK, CANCEL, OPTIONS, BYE',
    'Supported: replaces',
    'Content-Type: application/sdp',
  ];
  if (variant.pAssertedIdentity) {
    headers.splice(5, 0, `P-Asserted-Identity: <${fromUri}>`);
  }

  if (variant.xHeaders === 'forum-metacells') {
    headers.push(
      `X-CallId: ${callId}`,
      `X-SessionId: ${args.token}`,
      'X-CallAlias: metacells',
      'X-App: metacells',
      `X-Metacells-Action-Token: ${args.token}`,
    );
  } else if (variant.xHeaders === 'forum-simple') {
    const simpleId = randomUUID();
    headers.push(
      `X-CallId: ${simpleId}`,
      `X-SessionId: ${simpleId}`,
      'X-CallAlias: metacells',
      'X-App: metacells',
    );
  } else if (variant.xHeaders === 'forum-callid-sip') {
    headers.push(
      `X-CallId: ${callId}`,
      `X-SessionId: ${randomUUID()}`,
      'X-CallAlias: metacells',
      'X-App: metacells',
    );
  } else if (variant.xHeaders === 'forum-hyphen-call-id') {
    const simpleId = randomUUID();
    headers.push(
      `X-Call-ID: ${simpleId}`,
      `X-Session-ID: ${simpleId}`,
      'X-Call-Alias: metacells',
      'X-App: metacells',
    );
  }

  headers.push(`Content-Length: ${byteLength(sdp)}`, '', sdp);

  return {
    callId,
    branch,
    fromUri,
    toUri,
    request: headers.join('\r\n'),
  };
}

function parseStatuses(text) {
  const statuses = [];
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const match = line.match(/^SIP\/2\.0\s+(\d+)\s*(.*)$/i);
    if (match) statuses.push({ code: Number(match[1]), reason: match[2].trim() });
  }
  return statuses;
}

async function sendInvite(args, variant) {
  const built = buildInvite(args, variant);
  const chunks = [];
  let settled = false;

  return new Promise((resolve) => {
    const socket = tls.connect(
      {
        host: args.host,
        port: args.port,
        servername: args.host,
        rejectUnauthorized: true,
      },
      () => {
        socket.write(built.request);
      },
    );

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      const response = Buffer.concat(chunks).toString('utf8');
      resolve({
        name: variant.name,
        callId: built.callId,
        statuses: parseStatuses(response),
        timedOut: true,
        response,
      });
    }, args.timeoutMs);

    socket.on('data', (chunk) => {
      chunks.push(chunk);
      const response = Buffer.concat(chunks).toString('utf8');
      const statuses = parseStatuses(response);
      const final = statuses.find((status) => status.code >= 300);
      if (!final) return;
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.end();
      resolve({
        name: variant.name,
        callId: built.callId,
        statuses,
        timedOut: false,
        response,
      });
    });

    socket.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        name: variant.name,
        callId: built.callId,
        statuses: [],
        timedOut: false,
        error: error.message,
        response: Buffer.concat(chunks).toString('utf8'),
      });
    });

    socket.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const response = Buffer.concat(chunks).toString('utf8');
      resolve({
        name: variant.name,
        callId: built.callId,
        statuses: parseStatuses(response),
        timedOut: false,
        response,
      });
    });
  });
}

function formatStatuses(statuses) {
  if (!Array.isArray(statuses) || statuses.length === 0) return 'no SIP status';
  return statuses.map((status) => `${status.code} ${status.reason}`.trim()).join(' -> ');
}

function summarizeResponse(response) {
  return String(response || '')
    .split(/\r?\n/)
    .filter((line) => /^SIP\/2\.0\s+/i.test(line) || /^(Call-ID|To|From|Contact):/i.test(line))
    .slice(0, 20)
    .join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }
  if (!args.projectId || !args.projectId.startsWith('proj_')) {
    throw new Error('Missing --project-id proj_... or OPENAI_SIP_PROJECT_ID');
  }

  let variants = makeVariants();
  if (args.only) {
    variants = variants.filter((variant) => variant.name.includes(args.only));
  }
  if (args.limit > 0) variants = variants.slice(0, args.limit);

  console.log(JSON.stringify({
    host: args.host,
    port: args.port,
    projectId: args.projectId,
    localHost: args.localHost,
    token: args.token,
    variants: variants.length,
  }));

  for (const variant of variants) {
    const result = await sendInvite(args, variant);
    console.log(`\n[${result.name}] ${formatStatuses(result.statuses)}${result.timedOut ? ' (timeout)' : ''}`);
    if (result.error) console.log(`error=${result.error}`);
    const summary = summarizeResponse(result.response);
    if (args.verbose) {
      console.log(result.response || '(empty response)');
    } else if (summary) {
      console.log(summary);
    }
    await sleep(args.delayMs);
  }
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
