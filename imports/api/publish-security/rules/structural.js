const MAX_STRUCTURAL_FINDINGS = 50;

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeKind(value) {
  return String(value || '').trim().toLowerCase();
}

function buildFinding(rule, path, snippet = '') {
  return {
    ruleId: rule.id,
    group: rule.group,
    severity: rule.severity,
    title: rule.title,
    description: rule.description,
    recommendation: rule.recommendation,
    path: String(path || ''),
    snippet: String(snippet || '').replace(/\s+/g, ' ').trim().slice(0, 240),
  };
}

function visitObject(value, visitor, options = {}) {
  const maxDepth = Math.max(1, Number(options.maxDepth) || 12);
  const seen = new Set();

  const visit = (node, path, depth) => {
    if (depth > maxDepth || node == null) return;
    visitor(node, path, depth);
    if (typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, `${path}[${index}]`, depth + 1));
      return;
    }

    Object.entries(node).forEach(([key, child]) => {
      visit(child, path ? `${path}.${key}` : key, depth + 1);
    });
  };

  visit(value, '', 0);
}

function maybePush(findings, finding) {
  if (findings.length >= MAX_STRUCTURAL_FINDINGS) return;
  findings.push(finding);
}

function looksLikeInlineBlobKey(path) {
  return /(?:^|\.)(?:content|data|dataUrl|base64|binary|buffer|payload)$/iu.test(
    String(path || ''),
  );
}

function looksLikeInlineBlobValue(value) {
  const text = String(value || '').trim();
  return (
    /^data:[^;,]+;base64,/iu.test(text) ||
    (/^[A-Za-z0-9+/=]+$/u.test(text) && text.length > 4096)
  );
}

function findInlineBlobFindings(kind, payload) {
  if (kind !== 'workbook') return [];
  const rule = {
    id: 'structure.inline-large-content',
    group: 'structure',
    severity: 'high',
    title: 'Inline attachment or large payload content',
    description:
      'The workbook appears to contain inline attachment or large encoded payload content.',
    recommendation:
      'Externalize attachments and publish only intentional, sanitized workbook data.',
  };
  const findings = [];
  visitObject(payload, (node, path) => {
    if (findings.length >= MAX_STRUCTURAL_FINDINGS) return;
    if (typeof node !== 'string') return;
    if (!looksLikeInlineBlobKey(path) || !looksLikeInlineBlobValue(node)) return;
    maybePush(
      findings,
      buildFinding(rule, path, node.slice(0, 120)),
    );
  });
  return findings;
}

function isSuspiciousResourceName(name) {
  const value = String(name || '').trim();
  return /(?:^|\/)(?:\.env(?:\.[A-Za-z0-9_-]+)?|credentials\.json|id_rsa|id_ed25519|\.npmrc|\.pypirc|service-account[^/]*\.json)$/iu.test(
    value,
  );
}

function findSuspiciousResourceFindings(kind, payload) {
  if (kind !== 'formula-package') return [];
  const rule = {
    id: 'structure.suspicious-resource-name',
    group: 'structure',
    severity: 'critical',
    title: 'Sensitive resource name bundled in package',
    description:
      'The formula package references a filename commonly used for credentials or local secrets.',
    recommendation:
      'Remove secret files and replace them with explicit user-provided configuration or OAuth.',
  };
  const findings = [];
  visitObject(payload, (node, path) => {
    if (findings.length >= MAX_STRUCTURAL_FINDINGS) return;
    if (!isPlainObject(node)) return;
    const name = String(node.name || node.fileName || node.path || node.sourcePath || '').trim();
    if (!name || !isSuspiciousResourceName(name)) return;
    maybePush(findings, buildFinding(rule, path, name));
  });
  return findings;
}

function findDangerousChannelFindings(kind, payload) {
  if (kind !== 'formula-package') return [];
  const rule = {
    id: 'structure.dangerous-required-channel',
    group: 'structure',
    severity: 'high',
    title: 'Dangerous required channel',
    description:
      'The formula package requires a channel that can execute local commands, code, or broad external automation.',
    recommendation:
      'Require explicit moderator review and a clear user-facing description before publishing packages with dangerous channels.',
  };
  const findings = [];
  const requiredChannels = Array.isArray(payload?.definition?.requiredChannels)
    ? payload.definition.requiredChannels
    : [];
  requiredChannels.forEach((channel, index) => {
    const connectorId = normalizeKind(channel && channel.connectorId);
    if (!connectorId) return;
    if (!['shell', 'claude_code', 'github'].includes(connectorId)) return;
    const summary = String(channel && (channel.summary || channel.label || channel.description) || '').trim();
    const severityRule = summary
      ? { ...rule, severity: 'medium' }
      : rule;
    maybePush(
      findings,
      buildFinding(
        severityRule,
        `definition.requiredChannels[${index}]`,
        summary || connectorId,
      ),
    );
  });
  return findings;
}

function findExternalUrlFindings(kind, payload) {
  if (kind !== 'formula-package') return [];
  const rule = {
    id: 'structure.external-url-in-package',
    group: 'structure',
    severity: 'medium',
    title: 'External URL embedded in formula package',
    description:
      'The formula package contains external URLs in defaults, resources, or configuration.',
    recommendation:
      'Review embedded URLs and ensure they are required, trusted, and visible to moderators.',
  };
  const findings = [];
  visitObject(payload, (node, path) => {
    if (findings.length >= MAX_STRUCTURAL_FINDINGS) return;
    if (typeof node !== 'string') return;
    if (!/(?:^|\.)(?:defaults|bundledResources|configurableCells|executionGraph|resourceRoles)(?:\.|\[|$)/u.test(path)) {
      return;
    }
    const match = /\bhttps?:\/\/[^\s"'<>]+/iu.exec(node);
    if (!match) return;
    maybePush(findings, buildFinding(rule, path, match[0]));
  });
  return findings;
}

export function runStructuralPublishSecurityRules({ kind, payload }) {
  const normalizedKind = normalizeKind(kind);
  return [
    ...findInlineBlobFindings(normalizedKind, payload),
    ...findSuspiciousResourceFindings(normalizedKind, payload),
    ...findDangerousChannelFindings(normalizedKind, payload),
    ...findExternalUrlFindings(normalizedKind, payload),
  ];
}
