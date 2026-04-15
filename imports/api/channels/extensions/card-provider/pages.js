import { INTERNAL_URL_PARSE_BASE } from '../../../../../lib/service-defaults.js';

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function firstNonEmpty(...values) {
  for (let index = 0; index < values.length; index += 1) {
    const text = normalizeText(values[index]);
    if (text) return text;
  }
  return '';
}

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeBasePath(basePath = '/cards') {
  const normalized = `/${normalizeText(basePath).replace(/^\/+/, '').replace(/\/+$/, '')}`;
  return normalized === '/' ? '/cards' : normalized;
}

export function buildGenericCardPanPreviewPageUrl(settings, cardId, basePath = '/cards') {
  return `${normalizeText(settings && settings.publicBaseUrl)}${normalizeBasePath(basePath)}/pan/${encodeURIComponent(cardId)}`;
}

export function buildGenericCardOpsPageUrl(settings, cardId, basePath = '/cards') {
  return `${normalizeText(settings && settings.publicBaseUrl)}${normalizeBasePath(basePath)}/ops/${encodeURIComponent(cardId)}`;
}

export function buildGenericCardReviewPageUrl(settings, basePath = '/cards') {
  return `${normalizeText(settings && settings.publicBaseUrl)}${normalizeBasePath(basePath)}/review`;
}

function renderPanPreviewPage(cardId) {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Card PAN Reveal</title>
    <style>
      :root { color-scheme: light; }
      body { font-family: ui-sans-serif, system-ui, sans-serif; background:linear-gradient(180deg,#edf4f2 0%,#ddebe7 100%); color:#16322b; margin:0; }
      main { max-width:1100px; margin:24px auto; background:white; border:1px solid #c6dad3; border-radius:18px; padding:20px; box-shadow:0 12px 36px rgba(0,0,0,0.08); }
      h1 { margin:0 0 8px; font-size:28px; }
      p { line-height:1.5; }
      .meta { padding:12px 14px; background:#f3f8f6; border-radius:12px; margin:16px 0; }
      .actions { display:flex; gap:12px; flex-wrap:wrap; margin-top:16px; }
      button { border:0; border-radius:999px; padding:12px 18px; background:#165c4a; color:white; font-weight:600; cursor:pointer; }
      #errorText { color:#9d2f2f; min-height:24px; }
      #viewer { width:100%; min-height:720px; border:1px solid #c6dad3; border-radius:16px; background:#f7faf9; }
    </style>
  </head>
  <body>
    <main>
      <h1>Card PAN Reveal</h1>
      <p>This page loads the provider-hosted secure iframe for full PAN, CVV, and expiry.</p>
      <div class="meta">
        <div><strong>Card ID:</strong> <span id="cardId">${escapeHtml(cardId)}</span></div>
      </div>
      <div class="actions">
        <button id="refreshButton" type="button">Refresh reveal URL</button>
      </div>
      <p id="errorText"></p>
      <iframe
        id="viewer"
        referrerpolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
      ></iframe>
    </main>
    <script>
      const iframe = document.getElementById('viewer');
      const errorNode = document.getElementById('errorText');
      const loadReveal = async () => {
        errorNode.textContent = '';
        const response = await fetch(window.location.pathname + '/url', { method: 'GET' });
        const payload = await response.json();
        if (!response.ok) {
          throw new Error(payload.error || 'Failed to load PAN reveal URL');
        }
        if (!payload.accessUrl) {
          throw new Error('PAN reveal URL not available');
        }
        iframe.src = payload.accessUrl;
      };
      document.getElementById('refreshButton').addEventListener('click', async () => {
        try {
          await loadReveal();
        } catch (error) {
          errorNode.textContent = error && error.message ? error.message : String(error);
        }
      });
      (async () => {
        try {
          await loadReveal();
        } catch (error) {
          errorNode.textContent = error && error.message ? error.message : String(error);
        }
      })();
    </script>
  </body>
</html>`;
}

function renderOpsPage(basePath, cardId) {
  const normalizedBasePath = normalizeBasePath(basePath);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Card Ops</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, sans-serif; background:linear-gradient(180deg,#f0f4f3 0%,#e3ece8 100%); color:#16322b; margin:0; }
      main { max-width:1180px; margin:24px auto; background:white; border:1px solid #c7d8d1; border-radius:18px; padding:20px; box-shadow:0 12px 36px rgba(0,0,0,0.08); }
      h1 { margin:0 0 6px; font-size:28px; }
      p { line-height:1.5; }
      .toolbar, .actions { display:flex; gap:12px; flex-wrap:wrap; margin:16px 0; }
      .grid { display:grid; gap:16px; grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); }
      .panel { background:#f7faf9; border:1px solid #d5e2de; border-radius:14px; padding:14px; }
      .panel h2 { margin:0 0 10px; font-size:16px; }
      .row { display:flex; justify-content:space-between; gap:12px; padding:6px 0; border-bottom:1px solid #e5efeb; }
      .row:last-child { border-bottom:0; }
      .row .label { color:#506861; }
      .row .value { font-weight:600; text-align:right; word-break:break-word; }
      button { border:0; border-radius:999px; padding:11px 16px; background:#165c4a; color:white; font-weight:600; cursor:pointer; }
      button.danger { background:#9b2f2f; }
      button.secondary { background:#d3dfdb; color:#17352d; }
      #summary { min-height:24px; }
      #reviewEmpty { padding:12px 14px; background:#f7faf9; border-radius:12px; }
      table { width:100%; border-collapse:collapse; margin-top:12px; }
      th, td { border-bottom:1px solid #e4ece8; text-align:left; padding:10px 8px; vertical-align:top; }
      th { font-size:12px; text-transform:uppercase; letter-spacing:0.04em; color:#557269; }
      code { white-space:pre-wrap; word-break:break-word; }
    </style>
  </head>
  <body>
    <main>
      <h1>Card Ops</h1>
      <p>Operator view for one card: status, balance, limits, 3DS metadata, pending review items, and basic card actions.</p>
      <div class="toolbar">
        <div><strong>Card ID:</strong> <code id="cardId">${escapeHtml(cardId)}</code></div>
      </div>
      <div class="actions">
        <button type="button" data-action="refresh">Refresh</button>
        <button type="button" data-action="freeze">Freeze</button>
        <button type="button" data-action="unfreeze">Unfreeze</button>
        <button type="button" data-action="block">Block</button>
        <button type="button" data-action="unblock">Unblock</button>
        <button type="button" data-action="update-name" class="secondary">Update name</button>
        <button type="button" data-action="update-3ds-phone" class="secondary">Update 3DS phone</button>
        <button type="button" id="revealPanLink" class="secondary">Reveal PAN</button>
        <button type="button" data-action="delete" class="danger">Delete</button>
      </div>
      <p id="summary"></p>
      <div class="grid">
        <section class="panel">
          <h2>Card</h2>
          <div id="cardPanel"></div>
        </section>
        <section class="panel">
          <h2>Balance</h2>
          <div id="balancePanel"></div>
        </section>
        <section class="panel">
          <h2>3DS</h2>
          <div id="forwardingPanel"></div>
        </section>
      </div>
      <section class="panel" style="margin-top:16px;">
        <h2>Pending Review</h2>
        <div id="reviewEmpty" hidden>No pending review items for this card.</div>
        <table id="reviewTable" hidden>
          <thead>
            <tr>
              <th>Type</th>
              <th>Status</th>
              <th>Details</th>
              <th>Amount</th>
              <th>Created</th>
            </tr>
          </thead>
          <tbody></tbody>
        </table>
      </section>
      <section class="panel" style="margin-top:16px;">
        <h2>Transactions</h2>
        <div id="transactionsEmpty" hidden>No transactions.</div>
        <table id="transactionsTable" hidden>
          <thead>
            <tr>
              <th>Created</th>
              <th>Details</th>
              <th>Amount</th>
              <th>Currency</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody></tbody>
        </table>
      </section>
      <section class="panel" style="margin-top:16px;">
        <h2>Top-up Methods</h2>
        <div id="topupEmpty" hidden>No top-up methods.</div>
        <table id="topupTable" hidden>
          <thead>
            <tr>
              <th>Currency</th>
              <th>Method</th>
              <th>Minimum</th>
              <th>Deposit Address</th>
              <th>Fee</th>
              <th>Rate</th>
            </tr>
          </thead>
          <tbody></tbody>
        </table>
      </section>
    </main>
    <script>
      const summary = document.getElementById('summary');
      const cardPanel = document.getElementById('cardPanel');
      const balancePanel = document.getElementById('balancePanel');
      const forwardingPanel = document.getElementById('forwardingPanel');
      const revealPanLink = document.getElementById('revealPanLink');
      const reviewTable = document.getElementById('reviewTable');
      const reviewBody = reviewTable.querySelector('tbody');
      const reviewEmpty = document.getElementById('reviewEmpty');
      const transactionsTable = document.getElementById('transactionsTable');
      const transactionsBody = transactionsTable.querySelector('tbody');
      const transactionsEmpty = document.getElementById('transactionsEmpty');
      const topupTable = document.getElementById('topupTable');
      const topupBody = topupTable.querySelector('tbody');
      const topupEmpty = document.getElementById('topupEmpty');
      function escapeHtml(value) {
        return String(value == null ? '' : value)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }
      function renderRows(node, rows) {
        node.innerHTML = rows
          .filter((row) => String(row.value || '').trim() !== '')
          .map((row) =>
            '<div class="row"><div class="label">' + escapeHtml(row.label) +
            '</div><div class="value">' + escapeHtml(row.value) + '</div></div>'
          ).join('') || '<div class="row"><div class="label">State</div><div class="value">No data</div></div>';
      }
      function buildCardRows(state) {
        const details = state.details || {};
        const expiryMonth = Number(details.expiryMonth) || 0;
        const expiryYear = Number(details.expiryYear) || 0;
        return [
          { label: 'Holder', value: details.cardUser || details.userFullName || details.ownerName || '' },
          { label: 'Label', value: details.cardLabel || details.name || details.label || '' },
          { label: 'Status', value: details.status || '' },
          { label: 'Type', value: details.type || '' },
          { label: 'Last4', value: details.lastFour || details.last4 || '' },
          { label: 'Expiry', value: expiryMonth && expiryYear ? String(expiryMonth).padStart(2, '0') + '/' + String(expiryYear) : (details.expiryDate || '') },
          { label: 'Currency', value: details.currency || '' },
          { label: 'Limits', value: details.limits ? JSON.stringify(details.limits) : '' },
        ];
      }
      function buildBalanceRows(state) {
        const balance = state.balance || {};
        return [
          { label: 'Available', value: balance.balance || balance.availableBalance || '' },
          { label: 'Currency', value: balance.currency || '' },
          { label: 'Updated', value: balance.updatedAt || balance.fetchedAt || '' },
          { label: 'Error', value: balance.error || '' },
        ];
      }
      function buildForwardingRows(state) {
        const forwarding = state.forwarding || {};
        return [
          { label: 'Status', value: forwarding.status || '' },
          { label: 'OTP dial code', value: forwarding.otpPhoneNumberDialCode || '' },
          { label: 'OTP phone', value: forwarding.otpPhoneNumberNumber || '' },
          { label: 'Error', value: forwarding.error || '' },
        ];
      }
      async function loadState(message) {
        if (message) summary.textContent = message;
        const response = await fetch(window.location.pathname + '/state', { method: 'GET' });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'Failed to load card state');
        renderRows(cardPanel, buildCardRows(payload));
        renderRows(balancePanel, buildBalanceRows(payload));
        renderRows(forwardingPanel, buildForwardingRows(payload));
        const items = Array.isArray(payload.reviewItems) ? payload.reviewItems : [];
        reviewBody.innerHTML = '';
        reviewTable.hidden = !items.length;
        reviewEmpty.hidden = !!items.length;
        items.forEach((item) => {
          const row = document.createElement('tr');
          row.innerHTML =
            '<td>' + escapeHtml(item.event || '') + '</td>' +
            '<td>' + escapeHtml(item.status || '') + '</td>' +
            '<td>' + escapeHtml(item.details || '') + '</td>' +
            '<td>' + escapeHtml(item.amount == null ? '' : item.amount) + '</td>' +
            '<td>' + escapeHtml(item.createdAt || '') + '</td>';
          reviewBody.appendChild(row);
        });
        const transactions = Array.isArray(payload.transactions) ? payload.transactions : [];
        transactionsBody.innerHTML = '';
        transactionsTable.hidden = !transactions.length;
        transactionsEmpty.hidden = !!transactions.length;
        transactions.forEach((item) => {
          const row = document.createElement('tr');
          row.innerHTML =
            '<td>' + escapeHtml(item.createdAt || '') + '</td>' +
            '<td>' + escapeHtml(item.details || '') + '</td>' +
            '<td>' + escapeHtml(item.amount == null ? '' : item.amount) + '</td>' +
            '<td>' + escapeHtml(item.currency || '') + '</td>' +
            '<td>' + escapeHtml(item.status || '') + '</td>';
          transactionsBody.appendChild(row);
        });
        const topupMethods = Array.isArray(payload.topupMethods) ? payload.topupMethods : [];
        topupBody.innerHTML = '';
        topupTable.hidden = !topupMethods.length;
        topupEmpty.hidden = !!topupMethods.length;
        topupMethods.forEach((item) => {
          const row = document.createElement('tr');
          row.innerHTML =
            '<td>' + escapeHtml(item.currencyId || '') + '</td>' +
            '<td>' + escapeHtml(item.method || '') + '</td>' +
            '<td>' + escapeHtml(item.minimumAmount || '') + '</td>' +
            '<td><code>' + escapeHtml(item.address || '') + '</code></td>' +
            '<td>' + escapeHtml(item.fee || '') + '</td>' +
            '<td>' + escapeHtml(item.rate || '') + '</td>';
          topupBody.appendChild(row);
        });
        summary.textContent = message || 'Card state loaded';
      }
      async function executeAction(action) {
        let body = { action };
        if (action === 'block') {
          const reason = window.prompt('Block reason', 'Blocked from MetaCells');
          if (reason == null) return;
          body.reason = reason;
        }
        if (action === 'delete') {
          const confirmed = window.confirm('Delete this card? This action is destructive.');
          if (!confirmed) return;
        }
        if (action === 'update-name') {
          const name = window.prompt('New card name');
          if (name == null || !String(name).trim()) return;
          body.name = String(name).trim();
        }
        if (action === 'update-3ds-phone') {
          const dialCode = window.prompt('OTP dial code', '+1');
          if (dialCode == null || !String(dialCode).trim()) return;
          const phoneNumber = window.prompt('OTP phone number');
          if (phoneNumber == null || !String(phoneNumber).trim()) return;
          body.otpPhoneNumberDialCode = String(dialCode).trim();
          body.otpPhoneNumberNumber = String(phoneNumber).trim();
        }
        summary.textContent = 'Running action: ' + action + '...';
        const response = await fetch(window.location.pathname + '/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || ('Action failed: ' + action));
        await loadState('Action completed: ' + action);
      }
      document.querySelectorAll('[data-action]').forEach((button) => {
        button.addEventListener('click', () => {
          executeAction(button.getAttribute('data-action')).catch((error) => {
            summary.textContent = error && error.message ? error.message : String(error);
          });
        });
      });
      revealPanLink.addEventListener('click', () => {
        window.open('${normalizedBasePath}/pan/' + encodeURIComponent(document.getElementById('cardId').textContent || ''), '_blank', 'noopener');
      });
      loadState().catch((error) => {
        summary.textContent = error && error.message ? error.message : String(error);
      });
    </script>
  </body>
</html>`;
}

function renderReviewPage(basePath) {
  const normalizedBasePath = normalizeBasePath(basePath);
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Cards Review Queue</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, sans-serif; background:#f6f4ef; color:#1f1f1f; margin:0; }
      main { max-width:1200px; margin:24px auto; background:white; border:1px solid #ddd2bf; border-radius:18px; padding:20px; box-shadow:0 12px 36px rgba(0,0,0,0.08); }
      h1 { margin:0 0 8px; }
      .toolbar { display:flex; gap:12px; align-items:center; margin:16px 0; flex-wrap:wrap; }
      input, button { font: inherit; padding:10px 12px; border-radius:10px; border:1px solid #cdbfaa; }
      button { background:#1d6b57; color:white; border:0; cursor:pointer; }
      table { width:100%; border-collapse:collapse; margin-top:16px; }
      th, td { border-bottom:1px solid #eee4d4; text-align:left; padding:10px 8px; vertical-align:top; }
      th { font-size:12px; text-transform:uppercase; letter-spacing:0.04em; color:#715f45; }
      .empty { padding:16px; background:#faf6ee; border-radius:12px; margin-top:16px; }
      code { white-space:pre-wrap; word-break:break-word; }
    </style>
  </head>
  <body>
    <main>
      <h1>Cards Review Queue</h1>
      <p>Operational queue for non-final card events that may need manual follow-up. This page does not approve or decline transactions at provider level; it helps operators review pending or failed items.</p>
      <div class="toolbar">
        <label>Days <input id="days" type="number" min="1" max="90" value="30" /></label>
        <button id="refresh">Refresh</button>
      </div>
      <div id="summary"></div>
      <table id="table" hidden>
        <thead>
          <tr>
            <th>Type</th>
            <th>Card</th>
            <th>Status</th>
            <th>Details</th>
            <th>Amount</th>
            <th>Created</th>
          </tr>
        </thead>
        <tbody></tbody>
      </table>
      <div id="empty" class="empty" hidden>No pending review items.</div>
    </main>
    <script>
      const summary = document.getElementById('summary');
      const table = document.getElementById('table');
      const tbody = table.querySelector('tbody');
      const empty = document.getElementById('empty');
      async function loadItems() {
        const days = Math.max(1, Math.min(90, Number(document.getElementById('days').value) || 30));
        const response = await fetch('${normalizedBasePath}/review/items?days=' + encodeURIComponent(days));
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'Failed to load review queue');
        summary.textContent = 'Items: ' + String(payload.total || 0) + ' for last ' + String(payload.days || days) + ' days';
        tbody.innerHTML = '';
        const items = Array.isArray(payload.items) ? payload.items : [];
        table.hidden = !items.length;
        empty.hidden = !!items.length;
        items.forEach((item) => {
          const row = document.createElement('tr');
          row.innerHTML =
            '<td>' + String(item.event || '') + '</td>' +
            '<td><div>' + String(item.cardName || '') + '</div><code>' + String(item.cardId || '') + '</code></td>' +
            '<td>' + String(item.status || '') + '</td>' +
            '<td>' + String(item.details || '') + '</td>' +
            '<td>' + String(item.amount == null ? '' : item.amount) + '</td>' +
            '<td>' + String(item.createdAt || '') + '</td>';
          tbody.appendChild(row);
        });
      }
      document.getElementById('refresh').addEventListener('click', () => {
        loadItems().catch((error) => {
          summary.textContent = error && error.message ? error.message : String(error);
        });
      });
      loadItems().catch((error) => {
        summary.textContent = error && error.message ? error.message : String(error);
      });
    </script>
  </body>
</html>`;
}

export function createGenericCardProviderPagesMiddleware(config = {}) {
  const source = asPlainObject(config);
  const basePath = normalizeBasePath(source.basePath || '/cards');
  const resolveRevealUrl =
    typeof source.resolveRevealUrl === 'function' ? source.resolveRevealUrl : null;
  const resolveOpsState =
    typeof source.resolveOpsState === 'function' ? source.resolveOpsState : null;
  const executeOpsAction =
    typeof source.executeOpsAction === 'function' ? source.executeOpsAction : null;
  const listReviewItems =
    typeof source.listReviewItems === 'function' ? source.listReviewItems : null;

  if (!resolveRevealUrl || !resolveOpsState || !executeOpsAction || !listReviewItems) {
    throw new Error('Generic card provider pages middleware requires reveal, ops, and review callbacks');
  }

  return async (req, res, next) => {
    const url = normalizeText(req.url);

    const panUrlMatch = url.match(new RegExp(`^${basePath}/pan/([^/?#]+)/url(?:\\?.*)?$`));
    if (panUrlMatch) {
      try {
        const cardId = decodeURIComponent(panUrlMatch[1]);
        const accessUrl = normalizeText(await resolveRevealUrl({ cardId, req }));
        if (!accessUrl) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: 'PAN reveal URL not available' }));
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ cardId, accessUrl }));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: firstNonEmpty(error && error.message, error, 'Failed to load PAN reveal URL') }));
        return;
      }
    }

    const opsActionMatch = url.match(new RegExp(`^${basePath}/ops/([^/?#]+)/action(?:\\?.*)?$`));
    if (opsActionMatch && String(req.method || 'GET').toUpperCase() === 'POST') {
      try {
        const cardId = decodeURIComponent(opsActionMatch[1]);
        const payload = asPlainObject(req.body);
        const action = normalizeText(payload.action);
        const result = await executeOpsAction({ cardId, action, payload, req });
        const state = await resolveOpsState({ cardId, req });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ ok: true, action, result, state }));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: firstNonEmpty(error && error.message, error, 'Card action failed') }));
        return;
      }
    }

    const opsStateMatch = url.match(new RegExp(`^${basePath}/ops/([^/?#]+)/state(?:\\?.*)?$`));
    if (opsStateMatch) {
      try {
        const cardId = decodeURIComponent(opsStateMatch[1]);
        const state = await resolveOpsState({ cardId, req });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify(state));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: firstNonEmpty(error && error.message, error, 'Failed to load card ops state') }));
        return;
      }
    }

    const panPageMatch = url.match(new RegExp(`^${basePath}/pan/([^/?#]+)(?:\\?.*)?$`));
    if (panPageMatch) {
      try {
        const cardId = decodeURIComponent(panPageMatch[1]);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(renderPanPreviewPage(cardId));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(firstNonEmpty(error && error.message, error, 'Failed to render PAN preview page'));
        return;
      }
    }

    const opsPageMatch = url.match(new RegExp(`^${basePath}/ops/([^/?#]+)(?:\\?.*)?$`));
    if (opsPageMatch) {
      try {
        const cardId = decodeURIComponent(opsPageMatch[1]);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(renderOpsPage(basePath, cardId));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(firstNonEmpty(error && error.message, error, 'Failed to render card ops page'));
        return;
      }
    }

    const reviewItemsMatch = url.match(new RegExp(`^${basePath}/review/items(?:\\?.*)?$`));
    if (reviewItemsMatch) {
      try {
        const days = Math.max(
          1,
          Math.min(90, Number(new URL(url, INTERNAL_URL_PARSE_BASE).searchParams.get('days')) || 30),
        );
        const items = await listReviewItems({ days, req });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({
          days,
          total: Array.isArray(items) ? items.length : 0,
          items: Array.isArray(items) ? items : [],
        }));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ error: firstNonEmpty(error && error.message, error, 'Failed to load review queue') }));
        return;
      }
    }

    const reviewPageMatch = url.match(new RegExp(`^${basePath}/review(?:\\?.*)?$`));
    if (reviewPageMatch) {
      try {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.end(renderReviewPage(basePath));
        return;
      } catch (error) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end(firstNonEmpty(error && error.message, error, 'Failed to render review page'));
        return;
      }
    }

    next();
  };
}
