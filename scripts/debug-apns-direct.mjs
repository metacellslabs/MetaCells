import crypto from 'node:crypto';
import fs from 'node:fs';
import { connect as connectHttp2, constants as http2Constants } from 'node:http2';
import { DatabaseSync } from 'node:sqlite';
import '../lib/load-env.js';

function base64UrlEncode(value) {
  return Buffer.from(value).toString('base64url');
}

function buildProviderToken({ teamId, keyId, privateKey }) {
  const issuedAt = Math.floor(Date.now() / 1000);
  const encodedHeader = base64UrlEncode(JSON.stringify({ alg: 'ES256', kid: keyId }));
  const encodedClaims = base64UrlEncode(JSON.stringify({ iss: teamId, iat: issuedAt }));
  const signer = crypto.createSign('sha256');
  signer.update(`${encodedHeader}.${encodedClaims}`);
  signer.end();
  const signature = signer.sign(privateKey).toString('base64url');
  return `${encodedHeader}.${encodedClaims}.${signature}`;
}

function sendApnsRequest({ endpoint, deviceToken, providerToken, topic, payload }) {
  return new Promise((resolve, reject) => {
    const client = connectHttp2(endpoint);
    const request = client.request({
      [http2Constants.HTTP2_HEADER_METHOD]: 'POST',
      [http2Constants.HTTP2_HEADER_PATH]: `/3/device/${deviceToken}`,
      [http2Constants.HTTP2_HEADER_SCHEME]: 'https',
      [http2Constants.HTTP2_HEADER_AUTHORITY]: new URL(endpoint).host,
      authorization: `bearer ${providerToken}`,
      'apns-topic': topic,
      'apns-push-type': 'alert',
      'apns-priority': '10',
      'apns-expiration': '0',
      'content-type': 'application/json',
    });

    let status = 0;
    const chunks = [];

    request.on('response', (headers) => {
      status = Number(headers[http2Constants.HTTP2_HEADER_STATUS]) || 0;
    });
    request.on('data', (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    request.on('end', () => {
      client.close();
      resolve({
        status,
        body: Buffer.concat(chunks).toString('utf8'),
      });
    });
    request.on('error', (error) => {
      client.close();
      reject(error);
    });
    request.end(JSON.stringify(payload));
  });
}

const teamId = String(process.env.METACELLS_APNS_TEAM_ID || '').trim();
const keyId = String(process.env.METACELLS_APNS_KEY_ID || '').trim();
const keyPath = String(process.env.METACELLS_APNS_PRIVATE_KEY_PATH || '').trim();
const topic = String(process.env.METACELLS_PUSH_APNS_TOPIC || 'com.metacells.app').trim();
const privateKey = fs.readFileSync(keyPath, 'utf8');
const providerToken = buildProviderToken({ teamId, keyId, privateKey });

const db = new DatabaseSync('apps/app/.data/sqlite/metacells-state.db');
const rows = db.prepare(
  `SELECT id, doc
   FROM documents
   WHERE collection_name = 'mobile_push_devices'
     AND json_extract(doc, '$.provider') = 'apns'
   ORDER BY COALESCE(json_extract(doc, '$.updatedAt.__metacellsDate'), json_extract(doc, '$.updatedAt')) DESC`,
).all().slice(0, 2);
db.close();

const payload = {
  aps: {
    alert: {
      title: 'MetaCells direct APNs test',
      body: 'Direct APNs probe',
    },
    sound: 'default',
    badge: 1,
  },
  type: 'startup_test',
  requestId: `manual-${Date.now()}`,
  screen: 'approvals',
};

const results = [];
for (const row of rows) {
  const doc = JSON.parse(row.doc);
  const deviceToken = String(doc.pushToken || '');
  for (const endpoint of ['https://api.sandbox.push.apple.com', 'https://api.push.apple.com']) {
    try {
      const response = await sendApnsRequest({
        endpoint,
        deviceToken,
        providerToken,
        topic,
        payload,
      });
      results.push({
        id: row.id,
        tokenPreview: `${deviceToken.slice(0, 8)}...${deviceToken.slice(-4)}`,
        storedApnsEnvironment: doc.apnsEnvironment || '',
        disabledAt: doc.disabledAt || null,
        disableReason: doc.disableReason || '',
        endpoint,
        status: response.status,
        body: response.body,
      });
    } catch (error) {
      results.push({
        id: row.id,
        tokenPreview: `${deviceToken.slice(0, 8)}...${deviceToken.slice(-4)}`,
        storedApnsEnvironment: doc.apnsEnvironment || '',
        disabledAt: doc.disabledAt || null,
        disableReason: doc.disableReason || '',
        endpoint,
        error: String(error),
      });
    }
  }
}

console.log(JSON.stringify(results, null, 2));
