import crypto from 'node:crypto';
import { registerMethods } from '../../../lib/rpc.js';
import { check, Match } from '../../../lib/check.js';
import { publishSecurityRules } from './rules/index.js';
import { runStructuralPublishSecurityRules } from './rules/structural.js';

const MAX_TEXT_LENGTH = 20_000;
const MAX_FINDINGS_PER_RULE = 25;
const SEVERITY_ORDER = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};
const DEFAULT_POLICY = {
  rejectAt: 'critical',
  manualReviewAt: 'medium',
};

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeAssetKind(kind) {
  const value = String(kind || '').trim().toLowerCase();
  if (value === 'formula' || value === 'virtual-formula' || value === 'formula-package') {
    return 'formula-package';
  }
  if (value === 'workbook') return 'workbook';
  return value || 'unknown';
}

function normalizeSeverity(value) {
  const severity = String(value || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(SEVERITY_ORDER, severity)
    ? severity
    : 'low';
}

function normalizePolicy(policy) {
  const source = isPlainObject(policy) ? policy : {};
  const rejectAt = normalizeSeverity(source.rejectAt || DEFAULT_POLICY.rejectAt);
  const manualReviewAt = normalizeSeverity(
    source.manualReviewAt || DEFAULT_POLICY.manualReviewAt,
  );
  return {
    rejectAt,
    manualReviewAt,
  };
}

function isSeverityAtLeast(severity, threshold) {
  return (
    SEVERITY_ORDER[normalizeSeverity(severity)] >=
    SEVERITY_ORDER[normalizeSeverity(threshold)]
  );
}

function buildFindingFingerprint(finding) {
  const source = [
    finding && finding.ruleId,
    finding && finding.group,
    finding && finding.severity,
    finding && finding.path,
    finding && finding.snippet,
  ]
    .map((item) => String(item || '').trim())
    .join('\n');
  return crypto.createHash('sha256').update(source).digest('hex').slice(0, 16);
}

function withFindingFingerprints(findings) {
  return findings.map((finding) => ({
    ...finding,
    fingerprint:
      String(finding && finding.fingerprint ? finding.fingerprint : '').trim() ||
      buildFindingFingerprint(finding),
  }));
}

function buildSnippet(text, matchIndex, matchText) {
  const source = String(text || '').replace(/\s+/g, ' ').trim();
  const needle = String(matchText || '').trim();
  const index = Math.max(0, Number(matchIndex) || 0);
  const start = Math.max(0, index - 80);
  const end = Math.min(source.length, index + Math.max(needle.length, 1) + 80);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < source.length ? '...' : '';
  return `${prefix}${source.slice(start, end)}${suffix}`;
}

function pushTextEntry(entries, path, value, meta = {}) {
  const raw = String(value == null ? '' : value);
  if (!raw.trim()) return;
  entries.push({
    path,
    text: raw.length > MAX_TEXT_LENGTH ? raw.slice(0, MAX_TEXT_LENGTH) : raw,
    truncated: raw.length > MAX_TEXT_LENGTH,
    meta,
  });
}

function collectTextEntries(value, options = {}) {
  const entries = [];
  const maxDepth = Math.max(1, Number(options.maxDepth) || 12);
  const seen = new Set();

  const visit = (node, path, depth) => {
    if (depth > maxDepth || node == null) return;
    if (typeof node === 'string' || typeof node === 'number' || typeof node === 'boolean') {
      pushTextEntry(entries, path, node);
      return;
    }
    if (typeof node !== 'object') return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, `${path}[${index}]`, depth + 1));
      return;
    }

    Object.entries(node).forEach(([key, child]) => {
      const nextPath = path ? `${path}.${key}` : key;
      if (typeof child === 'string') {
        pushTextEntry(entries, nextPath, child, { key });
        return;
      }
      visit(child, nextPath, depth + 1);
    });
  };

  visit(value, '', 0);
  return entries;
}

function countScannedCells(workbook) {
  const sheets = isPlainObject(workbook && workbook.sheets) ? workbook.sheets : {};
  return Object.values(sheets).reduce((count, sheet) => {
    const cells = isPlainObject(sheet && sheet.cells) ? sheet.cells : {};
    return count + Object.keys(cells).length;
  }, 0);
}

function countFormulaPackageNodes(pkg) {
  const graph = isPlainObject(pkg && pkg.definition && pkg.definition.executionGraph)
    ? pkg.definition.executionGraph
    : {};
  return Array.isArray(graph.nodes) ? graph.nodes.length : 0;
}

function normalizeRule(rule) {
  const source = isPlainObject(rule) ? rule : {};
  return {
    id: String(source.id || '').trim(),
    group: String(source.group || 'general').trim(),
    severity: normalizeSeverity(source.severity),
    title: String(source.title || source.id || 'Security rule').trim(),
    description: String(source.description || '').trim(),
    recommendation: String(source.recommendation || '').trim(),
    patterns: Array.isArray(source.patterns) ? source.patterns : [],
  };
}

function runRule(rule, entries) {
  const findings = [];
  const normalizedRule = normalizeRule(rule);
  if (!normalizedRule.id || !normalizedRule.patterns.length) return findings;

  for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
    const entry = entries[entryIndex];
    const text = String(entry && entry.text ? entry.text : '');
    for (let patternIndex = 0; patternIndex < normalizedRule.patterns.length; patternIndex += 1) {
      const pattern = normalizedRule.patterns[patternIndex];
      if (!(pattern instanceof RegExp)) continue;
      const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
      const matcher = new RegExp(pattern.source, flags);
      let match = matcher.exec(text);
      while (match) {
        findings.push({
          ruleId: normalizedRule.id,
          group: normalizedRule.group,
          severity: normalizedRule.severity,
          title: normalizedRule.title,
          description: normalizedRule.description,
          recommendation: normalizedRule.recommendation,
          path: String(entry.path || ''),
          snippet: buildSnippet(text, match.index, match[0]),
        });
        if (findings.length >= MAX_FINDINGS_PER_RULE) return findings;
        match = matcher.exec(text);
      }
    }
  }
  return findings;
}

function summarizeFindings(findings) {
  const bySeverity = {};
  const byGroup = {};
  findings.forEach((finding) => {
    const severity = normalizeSeverity(finding && finding.severity);
    const group = String(finding && finding.group ? finding.group : 'general');
    bySeverity[severity] = (bySeverity[severity] || 0) + 1;
    byGroup[group] = (byGroup[group] || 0) + 1;
  });
  return {
    totalFindings: findings.length,
    bySeverity,
    byGroup,
  };
}

function decide(findings, policy) {
  const normalizedPolicy = normalizePolicy(policy);
  if (!findings.length) {
    return {
      decision: 'approve',
      highestSeverity: 'info',
      reason: 'No publish security findings detected.',
    };
  }
  const highest = findings.reduce((current, finding) => {
    const severity = normalizeSeverity(finding && finding.severity);
    return SEVERITY_ORDER[severity] > SEVERITY_ORDER[current] ? severity : current;
  }, 'info');
  if (isSeverityAtLeast(highest, normalizedPolicy.rejectAt)) {
    return {
      decision: 'reject',
      highestSeverity: highest,
      reason: 'Publish security findings require removal before publishing.',
    };
  }
  if (isSeverityAtLeast(highest, normalizedPolicy.manualReviewAt)) {
    return {
      decision: 'manual-review',
      highestSeverity: highest,
      reason: 'Security findings should be reviewed before approval.',
    };
  }
  return {
    decision: 'approve',
    highestSeverity: highest,
    reason: findings.length
      ? 'Only low-risk findings were detected.'
      : 'No publish security findings detected.',
  };
}

export function scanPublishAsset(asset, options = {}) {
  const source = isPlainObject(asset) ? asset : {};
  const kind = normalizeAssetKind(source.kind || options.kind);
  const policy = normalizePolicy(source.policy || options.policy);
  const payload = Object.prototype.hasOwnProperty.call(source, 'payload')
    ? source.payload
    : source;
  const entries = collectTextEntries(payload);
  const findings = withFindingFingerprints([
    ...publishSecurityRules.flatMap((rule) => runRule(rule, entries)),
    ...runStructuralPublishSecurityRules({ kind, payload }),
  ])
    .sort((left, right) => {
      const severityDiff =
        SEVERITY_ORDER[normalizeSeverity(right.severity)] -
        SEVERITY_ORDER[normalizeSeverity(left.severity)];
      if (severityDiff) return severityDiff;
      return String(left.ruleId || '').localeCompare(String(right.ruleId || ''));
    });
  const summary = summarizeFindings(findings);
  const decision = decide(findings, policy);
  return {
    ok: decision.decision !== 'reject',
    kind,
    decision: decision.decision,
    highestSeverity: decision.highestSeverity,
    reason: decision.reason,
    policy,
    generatedAt: new Date().toISOString(),
    scanned: {
      textEntries: entries.length,
      cells: kind === 'workbook' ? countScannedCells(payload) : 0,
      executionNodes: kind === 'formula-package' ? countFormulaPackageNodes(payload) : 0,
      rules: publishSecurityRules.length,
      structuralRules: 4,
    },
    summary,
    findings,
  };
}

export function assertPublishAssetSafe(asset, options = {}) {
  const report = scanPublishAsset(asset, options);
  if (report.decision !== 'reject') return report;
  const error = new Error(report.reason);
  error.code = 'publish-security-rejected';
  error.report = report;
  throw error;
}

export function initPublishSecurity() {
  registerMethods({
    'publishSecurity.scan'(input) {
      check(input, {
        kind: Match.Maybe(String),
        payload: Object,
        policy: Match.Maybe(Object),
      });
      return scanPublishAsset(input);
    },
  });
}

initPublishSecurity();
