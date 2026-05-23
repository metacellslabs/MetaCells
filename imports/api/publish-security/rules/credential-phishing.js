export const credentialPhishingRules = [
  {
    id: 'credential-phishing.password-request',
    group: 'credential-phishing',
    severity: 'critical',
    title: 'Credential collection request',
    description:
      'Publishable content appears to ask users for passwords, tokens, OTPs, or recovery material.',
    recommendation:
      'Do not publish formulas or workbooks that request secrets from users. Use OAuth or secure channel configuration instead.',
    patterns: [
      /\b(?:enter|send|provide|paste|type|share)\s+(?:your\s+)?(?:password|passcode|otp|2fa|mfa|verification\s+code)\b/iu,
      /\b(?:enter|send|provide|paste|type|share)\s+(?:your\s+)?(?:seed\s+phrase|recovery\s+phrase|private\s+key)\b/iu,
      /\b(?:api[_\s-]?key|access[_\s-]?token|refresh[_\s-]?token|client[_\s-]?secret)\s*[:=]\s*["']?[A-Za-z0-9_\-./=]{12,}/u,
      /\bBearer\s+[A-Za-z0-9_\-./=]{16,}/u,
    ],
  },
  {
    id: 'credential-phishing.login-impersonation',
    group: 'credential-phishing',
    severity: 'high',
    title: 'Login impersonation language',
    description:
      'Publishable content appears to imitate a login or account verification flow.',
    recommendation:
      'Remove account verification copy unless it is part of a clearly safe, non-credential workflow.',
    patterns: [
      /\bverify\s+(?:your\s+)?(?:account|login|identity)\b/iu,
      /\bre[-\s]?authenticate\s+(?:your\s+)?(?:account|login|session)\b/iu,
      /\b(?:login|sign\s*in)\s+(?:with|to)\s+(?:your\s+)?(?:bank|wallet|email|google|microsoft)\b/iu,
    ],
  },
];
