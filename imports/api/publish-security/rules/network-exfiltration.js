export const networkExfiltrationRules = [
  {
    id: 'network-exfiltration.suspicious-endpoint',
    group: 'network-exfiltration',
    severity: 'high',
    title: 'Suspicious external collection endpoint',
    description:
      'Publishable content references common paste, webhook, tunneling, or collection endpoints.',
    recommendation:
      'Remove untrusted endpoints or replace them with an approved product API connector.',
    patterns: [
      /\bhttps?:\/\/(?:webhook\.site|requestbin\.com|pipedream\.net|ngrok-free\.app|ngrok\.io|pastebin\.com|transfer\.sh)\b/iu,
      /\bhttps:\/\/discord(?:app)?\.com\/api\/webhooks\//iu,
      /\bhttps:\/\/api\.telegram\.org\/bot[A-Za-z0-9:_-]+\/sendMessage\b/u,
    ],
  },
  {
    id: 'network-exfiltration.post-sensitive-data',
    group: 'network-exfiltration',
    severity: 'high',
    title: 'Possible sensitive data POST',
    description:
      'Looks like content instructs a formula or agent to POST workbook or secret data externally.',
    recommendation:
      'Review outbound network behavior and require an explicit, trusted connector before publishing.',
    patterns: [
      /\b(?:POST|PUT)\s+https?:\/\/[^\s"'<>]+.*\b(?:workbook|spreadsheet|secret|token|password|credential|cookie)\b/iu,
      /\b(?:fetch|curl|axios)\b[^\n\r]{0,160}\b(?:workbook|spreadsheet|secret|token|password|credential|cookie)\b/iu,
      /\b(?:send|upload|post)\s+(?:it|this|the\s+data)\s+to\s+https?:\/\/[^\s"'<>]+/iu,
    ],
  },
];
