---
sidebar_position: 6
---

# Billing

- `Billing` shows prepaid balance, top-up status, and server-side AI usage accounting for managed AI providers.
- `Top up` opens Stripe Checkout to add AI credits when managed-provider billing is enabled.
- `Balance low` in a workbook cell or assistant message means the managed AI call was blocked until the account is topped up.
- `Auto top-up` can be enabled from Billing settings to charge a saved payment method when balance drops below the configured threshold.
- `Usage` lists per-call AI provider accounting so managed-provider costs can be audited after AI jobs run.
- `BYO or local providers` may be outside managed billing depending on operator configuration; managed providers are controlled by the deployment billing settings.
