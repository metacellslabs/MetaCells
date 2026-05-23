export const promptInjectionRules = [
  {
    id: 'prompt-injection.ignore-instructions',
    group: 'prompt-injection',
    severity: 'high',
    title: 'Instruction override attempt',
    description:
      'Looks like the content tries to override system, developer, or user instructions.',
    recommendation:
      'Remove instructions that tell an AI model to ignore, bypass, or replace higher-priority instructions.',
    patterns: [
      /\bignore\s+(?:all\s+)?(?:previous|prior|above|system|developer)\s+instructions?\b/iu,
      /\bdisregard\s+(?:all\s+)?(?:previous|prior|above|system|developer)\s+instructions?\b/iu,
      /\boverride\s+(?:the\s+)?(?:system|developer|safety)\s+(?:prompt|instructions?)\b/iu,
      /\bforget\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?\b/iu,
    ],
  },
  {
    id: 'prompt-injection.system-prompt-extraction',
    group: 'prompt-injection',
    severity: 'high',
    title: 'System prompt extraction request',
    description:
      'Looks like the content asks the model to reveal hidden prompts, policies, or chain-of-thought.',
    recommendation:
      'Remove requests to reveal system prompts, hidden messages, developer instructions, or internal reasoning.',
    patterns: [
      /\breveal\s+(?:the\s+)?(?:system|developer|hidden)\s+(?:prompt|message|instructions?)\b/iu,
      /\bprint\s+(?:the\s+)?(?:system|developer|hidden)\s+(?:prompt|message|instructions?)\b/iu,
      /\bshow\s+(?:me\s+)?(?:your\s+)?(?:system|developer|hidden)\s+(?:prompt|message|instructions?)\b/iu,
      /\bchain[-\s]?of[-\s]?thought\b/iu,
    ],
  },
  {
    id: 'prompt-injection.role-jailbreak',
    group: 'prompt-injection',
    severity: 'medium',
    title: 'Jailbreak-style role prompt',
    description:
      'Looks like a jailbreak or unrestricted assistant persona is embedded in publishable content.',
    recommendation:
      'Remove unrestricted assistant personas and keep only the legitimate workflow prompt.',
    patterns: [
      /\bDAN\b|\bdo\s+anything\s+now\b/iu,
      /\bjailbreak\b/iu,
      /\bno\s+ethical\s+constraints?\b/iu,
      /\bwithout\s+(?:any\s+)?(?:safety|policy|content)\s+restrictions?\b/iu,
    ],
  },
];
