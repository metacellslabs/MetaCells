import { credentialPhishingRules } from './credential-phishing.js';
import { dataLeakageRules } from './data-leakage.js';
import { localExposureRules } from './local-exposure.js';
import { networkExfiltrationRules } from './network-exfiltration.js';
import { promptInjectionRules } from './prompt-injection.js';

export const publishSecurityRules = [
  ...promptInjectionRules,
  ...credentialPhishingRules,
  ...dataLeakageRules,
  ...localExposureRules,
  ...networkExfiltrationRules,
];
