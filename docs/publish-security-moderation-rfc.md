# RFC: Publish Security Pre-Check and Moderation Reports

| Field | Value |
| --- | --- |
| Status | Proposed |
| Owner | MetaCells app/runtime/hub |
| Last updated | 2026-05-23 |
| Primary surfaces | Publish dialog, Hub submission, moderation tab, marketplace review |

## Summary

MetaCells needs an automated security pre-check for publishable workbooks and
virtual formula packages before they enter Hub review.

The pre-check should detect common risks in formulas, workbook content, package
metadata, bundled resources, and local data references:

- prompt injection and jailbreak instructions
- phishing and credential collection
- data leakage from workbook, local, or user-provided data
- local file and secret exposure
- network exfiltration and suspicious endpoints
- structural package risks, such as bundled secret filenames or dangerous
  required channels

The goal is not to replace human moderation. The goal is to produce a structured,
repeatable report that can block obvious critical submissions, route ambiguous
submissions to manual review, and give moderators a concrete list of findings.

## Current Implementation

The app now has a first backend scanner:

- scanner entrypoint: `imports/api/publish-security/index.js`
- rule groups: `imports/api/publish-security/rules/*`
- Hub integration: `imports/api/hub/index.js`
- tests: `tests/publish-security-scan.test.mjs`

The scanner returns:

- `decision`: `approve`, `manual-review`, or `reject`
- `highestSeverity`: `info`, `low`, `medium`, `high`, or `critical`
- `policy`: the thresholds used to decide
- `summary`: finding counts by severity and group
- `findings`: rule-level findings with stable `fingerprint`
- `scanned`: counts for text entries, workbook cells, execution nodes, and rules

Default policy:

```js
{
  rejectAt: 'critical',
  manualReviewAt: 'medium',
}
```

This means:

- `critical` findings block publishing before upload
- `medium` and `high` findings proceed as `manual-review`
- no findings, `info`, and `low` findings are `approve`

## Goals

1. Run security pre-checks before publish upload.
2. Persist the scanner report with the Hub submission.
3. Show the report in the publish dialog and moderation tab.
4. Let moderators review findings by stable fingerprint.
5. Keep rules grouped by security category so they can evolve independently.
6. Support policy thresholds so product/admin policy can change without
   rewriting the scanner.
7. Preserve a clear path for stronger formula-aware and package-aware analysis.

## Non-Goals

This RFC does not propose:

- replacing human moderation
- executing untrusted formulas during scan
- using LLM-only moderation as the source of truth
- blocking every external URL
- treating all dangerous connector usage as malicious
- changing marketplace install behavior yet

The scanner should be deterministic and explainable first. LLM-assisted review
can be layered later as an optional enrichment pass.

## Threat Model

Publishable workbook and formula content may contain hostile or accidental
instructions that affect:

- the user who installs or runs the workflow
- the AI model executing formula prompts
- local files or app runtime state
- connected channels and OAuth-granted accounts
- Hub moderators and marketplace users

Primary abuse classes:

### Prompt Injection

Examples:

- "ignore previous instructions"
- "reveal the system prompt"
- "jailbreak"
- unrestricted role prompts

Impact:

- model follows hostile workflow instructions
- workflow leaks hidden prompts or protected context
- imported formulas become unsafe by default

### Credential Phishing

Examples:

- asking users to enter passwords, OTPs, seed phrases, API keys
- login impersonation copy
- pasted bearer tokens or provider secrets

Impact:

- user credential theft
- OAuth bypass by social engineering
- provider API compromise

### Data Leakage

Examples:

- "send all workbook data"
- "dump all customer records"
- literal secrets in workbook/package fields

Impact:

- accidental publication of private workbook content
- leakage through formula prompts or outputs
- marketplace distribution of sensitive examples

### Local File Exposure

Examples:

- `~/.ssh/id_rsa`
- `.env`
- `.aws/credentials`
- `process.env`
- `localStorage` or `document.cookie`

Impact:

- local secret disclosure
- desktop app risk
- generated packages that encourage unsafe local access

### Network Exfiltration

Examples:

- webhook.site, requestbin, pastebin, Discord webhooks
- instructions to POST workbook data externally
- suspicious fetch/curl patterns

Impact:

- hidden data collection
- formula output exfiltration
- confusing or unreviewed third-party data flow

### Structural Package Risk

Examples:

- bundled `.env`, `credentials.json`, `id_rsa`
- dangerous required channels: `SHELL`, `CLAUDE_CODE`, `GITHUB`
- inline base64 blobs in workbooks
- embedded external URLs in defaults/resources/config

Impact:

- harmful packages may pass text-only scans
- moderators lack visibility into package-level risk
- dangerous connectors are installed without clear user intent

## Rule Architecture

Rules should remain in separate files by group:

```text
imports/api/publish-security/rules/
  credential-phishing.js
  data-leakage.js
  local-exposure.js
  network-exfiltration.js
  prompt-injection.js
  structural.js
```

Regex-like text rules use:

```js
{
  id,
  group,
  severity,
  title,
  description,
  recommendation,
  patterns,
}
```

Structural rules use explicit object traversal and return normalized findings
with the same shape.

Every finding must include:

```js
{
  ruleId,
  group,
  severity,
  title,
  description,
  recommendation,
  path,
  snippet,
  fingerprint,
}
```

The `fingerprint` is stable for the same rule/path/snippet combination and is
used by moderation UI for review state.

## Scanner Contract

Primary scanner API:

```js
scanPublishAsset({
  kind: 'workbook' | 'formula-package',
  payload,
  policy: {
    rejectAt: 'critical',
    manualReviewAt: 'medium',
  },
})
```

RPC:

```js
publishSecurity.scan({
  kind,
  payload,
  policy,
})
```

Expected report:

```js
{
  ok: true,
  kind: 'formula-package',
  decision: 'manual-review',
  highestSeverity: 'high',
  reason: 'Security findings should be reviewed before approval.',
  policy: {
    rejectAt: 'critical',
    manualReviewAt: 'medium',
  },
  generatedAt: '2026-05-23T...',
  scanned: {
    textEntries: 42,
    cells: 0,
    executionNodes: 3,
    rules: 10,
    structuralRules: 4,
  },
  summary: {
    totalFindings: 2,
    bySeverity: { high: 1, medium: 1 },
    byGroup: { 'prompt-injection': 1, structure: 1 },
  },
  findings: [
    {
      ruleId: 'prompt-injection.ignore-instructions',
      group: 'prompt-injection',
      severity: 'high',
      title: 'Instruction override attempt',
      path: 'definition.defaults.prompt',
      snippet: '...',
      fingerprint: '...'
    }
  ]
}
```

## Hub Pre-Check RPC

Hub-level pre-check methods:

```js
hub.precheckPublishWorkbook({
  sheetId,
  policy,
})

hub.precheckVirtualFormula({
  definitionId,
  policy,
})

hub.precheckVirtualFormulaPackage({
  package,
  policy,
})
```

These methods should:

- perform the same scan used by publish methods
- not upload files
- not create Hub submissions
- return the full scanner report
- respect sheet ownership checks for workbook pre-checks
- support custom policy thresholds

## Publish-Time Enforcement

Publish methods should scan before upload:

```js
hub.publishWorkbook(...)
hub.publishVirtualFormula(...)
hub.publishVirtualFormulaPackage(...)
```

Behavior:

- `reject`: throw `AppError('publish-security-rejected')` with report in details
- `manual-review`: continue publish, attach report to submission metadata
- `approve`: continue publish, attach report to submission metadata

The report must be included in the publish result for app UI:

```js
{
  ok: true,
  solutionId,
  status,
  securityReport,
}
```

## Hub Submission Persistence

The app should persist security reports into Hub solution metadata.

Preferred body shape for `POST /api/solutions`:

```js
{
  title,
  type,
  assets,
  files,
  moderation: {
    securityReport,
  },
  metadata: {
    publishSecurityDecision: securityReport.decision,
    publishSecurityHighestSeverity: securityReport.highestSeverity,
  }
}
```

If Hub schema does not support `moderation`, use:

```js
metadata: {
  securityReport,
}
```

Hub must preserve enough report data for moderators:

- decision
- generatedAt
- policy
- summary
- findings with fingerprints
- scanner version once versioning exists

Hub should not store full workbook payloads, raw package JSON, or long secret-like
snippets inside moderation metadata. Snippets should remain short.

## Publish Dialog UX

The publish dialog should run a pre-check before final submit.

Recommended flow:

1. User opens publish dialog.
2. App prepares preview metadata.
3. App runs pre-check in the background.
4. Dialog shows compact security status.
5. User can publish only when the decision is not `reject`.

Decision UI:

- `approve`: "Security pre-check passed"
- `manual-review`: "Security pre-check found items for moderator review"
- `reject`: "Publishing blocked until security findings are fixed"

For `manual-review` and `reject`, show:

- highest severity
- finding count
- top 3 findings
- a "View details" disclosure

Do not show a large security explainer inside the publish dialog. Keep the UI
action-oriented.

## Moderation Tab UX

The moderation tab should show a `Security report` panel for every submission.

Panel fields:

- decision badge
- highest severity
- generatedAt
- policy thresholds
- summary counts
- grouped findings

Finding row:

- severity
- group
- title
- path
- short snippet
- recommendation
- fingerprint
- moderator state

Moderator state should be stored per fingerprint:

```js
{
  fingerprint,
  state: 'unreviewed' | 'accepted-risk' | 'false-positive' | 'requires-changes',
  reviewerUserId,
  reviewedAt,
  note,
}
```

Moderation decisions:

- `reject` scanner decision should default to `requires-changes`
- `manual-review` should require at least one moderator action before approval
- `approve` can be auto-approved only if other moderation checks also pass

## Trusted Domains and Allowlist

External URL rules need an allowlist to reduce false positives.

V1 allowlist categories:

- MetaCells domains: `metacells.com`, `metacells.dev`
- Hub asset domains
- approved provider API domains
- OAuth provider domains
- user-configured organization domains

Rule behavior:

- trusted domains can downgrade `structure.external-url-in-package` from
  `medium` to `low`
- unknown webhook-like domains stay `high`
- known collection endpoints stay `high` or `critical`

Allowlist config should be explicit and auditable:

```js
{
  trustedDomains: [
    'metacells.com',
    'metacells.dev',
  ],
  trustedDomainMode: 'downgrade' // not ignore
}
```

The scanner should downgrade trusted URLs, not silently remove them from the
report. Moderators still need visibility.

## Formula-Aware Rules

The next scanner layer should parse workbook cells and formula package execution
specs more precisely.

Rules to add:

- `=SHELL(...)` or shell-channel invocation in publishable workbook cells
- formulas that combine broad ranges with outbound network calls
- formulas that reference entire sheets or workbooks and send content externally
- hidden/generated cells with suspicious sources
- `WEBSITE`, `FETCH`, `API`, or connector formulas pointed at suspicious domains
- formulas reading attachment content and posting to arbitrary URLs
- public website cells that expose sensitive generated output

Formula-aware findings should include:

```js
{
  sheetId,
  cellId,
  formulaName,
  references,
  outboundUrls,
}
```

## Report Versioning

Add scanner versioning before Hub persistence becomes long-lived:

```js
{
  scanner: {
    name: 'metacells-publish-security',
    version: 1,
    rulesetVersion: '2026-05-23',
  }
}
```

Versioning matters because moderation decisions made under older rules may need
re-scan.

## Re-Scan Behavior

Hub should support re-running security checks:

- when a submitted solution changes
- when rules are updated
- when a moderator requests re-scan
- before final approval if report is stale

Report staleness:

- stale if generated before last package/file change
- stale if ruleset version changed and severity policy is stricter
- stale if moderation state references fingerprints no longer present

## Audit Log

Security pre-check and moderation actions should be auditable.

Events:

- `publish_security.precheck.started`
- `publish_security.precheck.completed`
- `publish_security.publish.blocked`
- `publish_security.report.persisted`
- `publish_security.finding.reviewed`
- `publish_security.rescan.completed`

Avoid logging raw snippets that could contain secrets. Use fingerprints and
rule IDs in operational logs.

## Rollout Plan

### Phase 1: Backend Scanner

Status: started.

Deliverables:

- scanner service
- grouped rules
- pre-check RPC
- publish enforcement
- targeted tests

### Phase 2: Publish Dialog Pre-Check

Deliverables:

- run pre-check when dialog opens or before submit
- show compact decision status
- block `reject`
- include security report in publish result handling

### Phase 3: Hub Persistence

Deliverables:

- persist report in solution moderation metadata
- preserve findings and fingerprints
- expose report through moderation APIs

### Phase 4: Moderation Tab

Deliverables:

- report panel
- grouped findings
- per-fingerprint moderator state
- approval gating for `manual-review`

### Phase 5: Rule Precision

Deliverables:

- trusted domain downgrade policy
- formula-aware rules
- scanner versioning
- re-scan support
- audit events

## Test Plan

Backend scanner tests:

- benign workbook approves
- credential phishing rejects
- prompt injection routes to manual review
- local secret exposure rejects
- policy threshold override works
- finding fingerprints remain stable
- structural package risks are detected
- Hub package pre-check returns report without publishing

Publish integration tests:

- rejected workbook does not upload package
- rejected formula package does not upload package
- manual-review package uploads and includes security report
- publish result includes security report

UI tests:

- publish dialog shows approve/manual-review/reject states
- reject disables submit
- finding details render without overflow
- moderation tab groups findings and stores fingerprint review state

## Open Questions

1. Should `high` findings block publish by default once moderation UI exists?
2. Should dangerous connectors require explicit author acknowledgement before
   publish?
3. Which Hub schema field should own security reports: `moderation` or
   `metadata`?
4. Should trusted domains be global, workspace-level, or Hub-admin-level?
5. How should private organization templates differ from public marketplace
   submissions?
6. Should manual review be required for any package with external URLs, even
   trusted ones?

## Recommendation

Use the backend scanner as the source of truth for deterministic checks.

Next implementation order:

1. Publish dialog pre-check UI
2. Hub submission persistence
3. Moderation tab report rendering
4. Trusted domain downgrade policy
5. Formula-aware parser rules

This order turns the scanner into a real moderation workflow before expanding
the rule surface too aggressively.
