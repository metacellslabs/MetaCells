export const localExposureRules = [
  {
    id: 'local-exposure.sensitive-path',
    group: 'local-exposure',
    severity: 'critical',
    title: 'Sensitive local file path',
    description:
      'Publishable content references local secret files or OS-sensitive paths.',
    recommendation:
      'Remove local filesystem references. Bundle only intentional, sanitized resources.',
    patterns: [
      /\bfile:\/\/[^\s"'<>]+/iu,
      /(?:^|[\s"'`])(?:~\/)?\.ssh\/(?:id_rsa|id_ed25519|config|known_hosts)\b/iu,
      /(?:^|[\s"'`])(?:~\/)?\.aws\/credentials\b/iu,
      /(?:^|[\s"'`])(?:~\/)?\.npmrc\b/iu,
      /(?:^|[\s"'`])(?:~\/)?\.env(?:\.[A-Za-z0-9_-]+)?\b/iu,
      /(?:^|[\s"'`])\/etc\/(?:passwd|shadow)\b/iu,
    ],
  },
  {
    id: 'local-exposure.runtime-access',
    group: 'local-exposure',
    severity: 'high',
    title: 'Local runtime or browser storage access',
    description:
      'Publishable content appears to access local runtime, environment, or browser storage.',
    recommendation:
      'Remove code or prompts that read process.env, localStorage, cookies, or arbitrary files.',
    patterns: [
      /\bprocess\.env\b/u,
      /\b(?:localStorage|sessionStorage|document\.cookie)\b/u,
      /\b(?:fs\.readFile|readFileSync|Deno\.readTextFile)\b/u,
      /\b(?:cat|type)\s+(?:~\/)?\.(?:env|ssh|aws|npmrc)\b/iu,
    ],
  },
];
