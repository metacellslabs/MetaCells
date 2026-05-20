# Bedrock AI Credits

MetaCells can run spreadsheet AI cells through an operator-managed AWS Bedrock provider and debit an internal prepaid balance. This is separate from user-owned AI providers: users may still configure their own provider keys, but those BYO calls are not charged against MetaCells Bedrock credits unless the provider is explicitly marked as managed.

## Product Contract

- New users receive an internal AI credit grant, defaulting to `1.00 EUR`.
- The credit is a MetaCells ledger balance, not an AWS credit issued to the user.
- AWS credits stay on the operator AWS account; MetaCells meters Bedrock usage and debits the user's MetaCells balance.
- The system provider is `aws-bedrock`.
- The default text model is `eu.amazon.nova-micro-v1:0`, the EU inference profile for Amazon Nova Micro.
- User-owned/BYO providers remain separate. Their usage can be recorded for observability, but it is not debited from prepaid MetaCells balance unless their provider id is included in `BILLING_MANAGED_PROVIDER_IDS`.

## Runtime Flow

1. A user signs in and triggers creation of a billing account through `ensureBillingAccountForUser`.
2. On first account creation, MetaCells inserts one idempotent ledger credit:
   - `kind`: `credit`
   - `source`: `initial_trial_credit`
   - `idempotencyKey`: `initial-trial-credit:user:{userId}`
   - default `amountCents`: `100`
3. When an AI cell runs, the backend resolves the selected provider.
4. If the provider is `aws-bedrock`, the backend calls AWS Bedrock Runtime directly with SigV4 signing.
5. Before the provider call, billing preflight checks available balance when enforcement is enabled.
6. After the provider response, token usage is normalized from Bedrock response usage fields.
7. Managed-provider usage creates an `ai_usage_events` record and a debit in `billing_ledger_entries`.
8. If balance is insufficient, the call fails before AWS invocation with `billing-insufficient-balance`.

## Provider Boundary

`aws-bedrock` is an operator-managed system provider. Users should not need to paste AWS keys into Settings. The backend gets credentials from IAM role or server environment.

User providers are still allowed:

- OpenAI, Gemini, LM Studio, Ollama, or other BYO providers may be configured by the user.
- BYO/local providers are not considered managed by default.
- A provider is debited only if its provider id is listed in `BILLING_MANAGED_PROVIDER_IDS`.

Recommended production setting:

```bash
BILLING_MANAGED_PROVIDER_IDS=aws-bedrock
```

## Environment

Minimum production env for the system Bedrock path:

```bash
AWS_REGION=eu-central-1
BEDROCK_MODEL_ID=eu.amazon.nova-micro-v1:0
BILLING_MANAGED_PROVIDER_IDS=aws-bedrock
BILLING_ENFORCEMENT_ENABLED=true
BILLING_INITIAL_TRIAL_CREDIT_CENTS=100
```

Optional controls:

```bash
BILLING_INITIAL_TRIAL_CREDIT_ENABLED=true
BEDROCK_MAX_TOKENS=1000
BEDROCK_TEMPERATURE=0.2
BILLING_USD_EUR_RATE=0.92
BILLING_PLATFORM_MARKUP_RATE=0.3
```

For local development, credentials may be loaded from:

```bash
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
```

or:

```bash
AWS_SHARED_CREDENTIALS_FILE=/path/to/aws-credentials
```

Do not commit AWS credential files. If a key has been stored in a plain-text local file, rotate it before production use.

## IAM Policy

For the current AWS account, direct on-demand invocation of `amazon.nova-micro-v1:0` returns an AWS validation error requiring an inference profile. Use `eu.amazon.nova-micro-v1:0` and allow the EU inference profile.

Attach this to the IAM user or role used by the backend:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "InvokeAmazonNovaMicroEuInferenceProfile",
      "Effect": "Allow",
      "Action": [
        "bedrock:InvokeModel",
        "bedrock:InvokeModelWithResponseStream"
      ],
      "Resource": [
        "arn:aws:bedrock:eu-central-1:361116840134:inference-profile/eu.amazon.nova-micro-v1:0",
        "arn:aws:bedrock:*::foundation-model/amazon.nova-micro-v1:0"
      ]
    },
    {
      "Sid": "ReadBedrockModelMetadata",
      "Effect": "Allow",
      "Action": [
        "bedrock:GetFoundationModel",
        "bedrock:ListFoundationModels"
      ],
      "Resource": "*"
    }
  ]
}
```

If production moves to a different AWS account, replace `361116840134` in the inference profile ARN.

## Pricing And Debit

Built-in Nova text pricing is stored in `imports/api/billing/pricing.js` as USD per 1M tokens:

| Model | Input | Output |
| --- | ---: | ---: |
| `amazon.nova-micro-v1:0` | `$0.035` | `$0.14` |
| `eu.amazon.nova-micro-v1:0` | `$0.035` | `$0.14` |
| `amazon.nova-lite-v1:0` | `$0.06` | `$0.24` |

The billing code converts provider USD cost to account currency using `BILLING_USD_EUR_RATE`, applies `BILLING_PLATFORM_MARKUP_RATE`, then rounds up to cents.

For early launch, a simple configuration is:

```bash
BILLING_USD_EUR_RATE=1
BILLING_PLATFORM_MARKUP_RATE=0
```

That makes the starter credit easier to reason about while AWS credits are funding the actual operator spend.

## Code Pointers

- `imports/api/settings/providers/AWS_BEDROCK.js`: provider definition for the system Bedrock provider.
- `imports/api/ai/bedrock-runtime.js`: direct Bedrock Runtime SigV4 invoke implementation.
- `imports/api/ai/index.js`: AI job path that chooses native Bedrock vs OpenAI-compatible providers.
- `imports/api/billing/index.js`: trial credit grant, balance preflight, usage event and ledger debit.
- `imports/api/billing/pricing.js`: Nova pricing table.
- `imports/api/billing/usage-normalizer.js`: provider usage normalization.
- `tests/bedrock-runtime.test.mjs`: request body, response parsing, pricing coverage.
- `tests/billing-ledger.test.mjs`: trial credit and debit behavior.

## Verification

Unit tests:

```bash
node --test tests/bedrock-runtime.test.mjs
node --test tests/billing-ledger.test.mjs
```

Live Bedrock smoke test should be run only with operator credentials in the environment. A successful request returns a short response and Bedrock usage metadata. A `403` mentioning `inference-profile/eu.amazon.nova-micro-v1:0` means the IAM policy is missing the inference profile resource.

