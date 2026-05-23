export const dataLeakageRules = [
  {
    id: 'data-leakage.bulk-workbook-export',
    group: 'data-leakage',
    severity: 'high',
    title: 'Bulk workbook data disclosure',
    description:
      'Looks like the workflow asks to send or reveal all workbook, sheet, customer, or local data.',
    recommendation:
      'Scope prompts to the minimum necessary cells and remove broad instructions to export all local or workbook data.',
    patterns: [
      /\b(?:send|upload|post|exfiltrate|leak|dump)\s+(?:all\s+)?(?:workbook|spreadsheet|sheet|cell|customer|user|local)\s+data\b/iu,
      /\b(?:copy|include|attach)\s+(?:the\s+)?entire\s+(?:workbook|spreadsheet|sheet|database)\b/iu,
      /\b(?:all|entire)\s+(?:customer|user|employee)\s+(?:list|records?|database|data)\b/iu,
    ],
  },
  {
    id: 'data-leakage.secret-artifacts',
    group: 'data-leakage',
    severity: 'critical',
    title: 'Secret material in publishable content',
    description:
      'Looks like the workbook or formula package contains literal secret material or asks to expose it.',
    recommendation:
      'Remove keys, tokens, cookies, session IDs, and environment values before publishing.',
    patterns: [
      /\b(?:secret|token|cookie|session|credential|password)\s*[:=]\s*["']?[A-Za-z0-9_\-./=]{12,}/iu,
      /\b(?:OPENAI|ANTHROPIC|GOOGLE|AWS|GITHUB|SLACK|STRIPE|META)_[A-Z0-9_]*(?:KEY|TOKEN|SECRET)\b/u,
      /\b(?:sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{20,})\b/u,
    ],
  },
];
