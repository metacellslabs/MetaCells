import { defineAIProvider } from './definition.js';

export default defineAIProvider({
  id: 'aws-bedrock',
  name: 'AWS Bedrock',
  type: 'bedrock',
  auth: {
    apiKeyMode: 'none',
  },
  baseUrl: '',
  model: 'eu.amazon.nova-micro-v1:0',
  apiKey: '',
  enabled: true,
  availableModels: [
    'amazon.nova-micro-v1:0',
    'eu.amazon.nova-micro-v1:0',
    'amazon.nova-lite-v1:0',
    'anthropic.claude-3-7-sonnet-20250219-v1:0',
    'anthropic.claude-3-5-sonnet-20241022-v2:0',
    'amazon.nova-pro-v1:0',
  ],
  credentialLinks: [
    {
      label: 'Amazon Bedrock',
      url: 'https://aws.amazon.com/bedrock/',
    },
  ],
  credentialSteps: [
    'Enable Amazon Nova Micro in the Bedrock model catalog.',
    'Grant the backend IAM principal bedrock:InvokeModel for the target model.',
    'Set AWS_REGION and BEDROCK_MODEL_ID in the backend environment.',
    'Provide credentials through IAM role, AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY, or AWS_SHARED_CREDENTIALS_FILE.',
  ],
  capabilities: {
    text2text: {
      enabled: true,
      model: 'eu.amazon.nova-micro-v1:0',
      defaultModelId: 'eu.amazon.nova-micro-v1:0',
      models: [
        'eu.amazon.nova-micro-v1:0',
        'amazon.nova-micro-v1:0',
        'amazon.nova-lite-v1:0',
      ],
    },
    imageGeneration: {
      enabled: false,
    },
  },
  fields: [
    {
      key: 'baseUrl',
      label: 'Gateway base URL',
      type: 'text',
      placeholder: 'Optional OpenAI-compatible Bedrock gateway',
      helperText: 'Leave empty to call AWS Bedrock Runtime directly.',
    },
    {
      key: 'model',
      label: 'Model',
      type: 'text',
      placeholder: 'eu.amazon.nova-micro-v1:0',
    },
  ],
});
