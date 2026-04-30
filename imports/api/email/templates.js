export const EMAIL_TEMPLATE_DEFINITIONS = {
  'user.welcome': {
    subject: 'Welcome to MetaCells',
    preheader: 'Your account is ready.',
    requiredVariables: ['userName', 'appUrl', 'supportEmail'],
    text: `Hi {{userName}},

Welcome to MetaCells. Your account is ready.

Open MetaCells:
{{appUrl}}

Useful next steps:
- Connect an AI provider or use an available MetaCells-managed provider.
- Connect channels you want automations to use.
- Add prepaid balance if billing is enabled for your workspace.

Need help? Reply to this email or contact {{supportEmail}}.`,
  },
  'action.request.pending': {
    subject: 'MetaCells needs your review: {{requestTitle}}',
    preheader: 'Approve, cancel, or reply to continue the workflow.',
    requiredVariables: ['userName', 'requestTitle', 'requestSummary', 'originLabel', 'actionUrl'],
    text: `Hi {{userName}},

MetaCells is waiting for your review.

Request: {{requestTitle}}
From: {{originLabel}}
Summary: {{requestSummary}}

Review it here:
{{actionUrl}}

{{#expiresAt}}This request is expected to expire at {{expiresAt}}.{{/expiresAt}}`,
  },
  'action.request.resolved': {
    subject: 'Review {{requestStatus}}: {{requestTitle}}',
    preheader: 'A MetaCells review request was updated.',
    requiredVariables: ['userName', 'requestTitle', 'requestStatus', 'resolvedBy', 'resultSummary', 'actionUrl'],
    text: `Hi {{userName}},

The review request "{{requestTitle}}" was {{requestStatus}}.

Resolved by: {{resolvedBy}}
Result: {{resultSummary}}

Open the request:
{{actionUrl}}`,
  },
  'schedule.confirmation.required': {
    subject: 'Scheduled MetaCells run needs confirmation',
    preheader: 'A scheduled workflow is paused until you review it.',
    requiredVariables: ['userName', 'scheduleLabel', 'dueAt', 'requestTitle', 'actionUrl'],
    text: `Hi {{userName}},

Your scheduled MetaCells run is paused until you confirm it.

Schedule: {{scheduleLabel}}
Due: {{dueAt}}
Request: {{requestTitle}}

Review it here:
{{actionUrl}}`,
  },
  'schedule.failed': {
    subject: 'Scheduled MetaCells run failed: {{scheduleLabel}}',
    preheader: 'A scheduled workflow could not complete.',
    requiredVariables: ['userName', 'scheduleLabel', 'dueAt', 'statusText', 'runUrl'],
    text: `Hi {{userName}},

A scheduled MetaCells run could not complete.

Schedule: {{scheduleLabel}}
Due: {{dueAt}}
Status: {{statusText}}

Open the run:
{{runUrl}}`,
  },
  'billing.topup.succeeded': {
    subject: 'MetaCells balance topped up',
    preheader: '{{amount}} was added to your prepaid balance.',
    requiredVariables: ['userName', 'amount', 'balance', 'billingUrl'],
    text: `Hi {{userName}},

Your MetaCells prepaid balance was topped up.

Amount added: {{amount}}
Current balance: {{balance}}

Billing:
{{billingUrl}}

{{#receiptUrl}}Receipt:
{{receiptUrl}}{{/receiptUrl}}`,
  },
  'billing.auto_topup.failed': {
    subject: 'MetaCells auto top-up failed',
    preheader: 'Please update billing to keep managed AI providers available.',
    requiredVariables: ['userName', 'amount', 'failureSummary', 'billingUrl'],
    text: `Hi {{userName}},

MetaCells could not complete your automatic top-up.

Attempted amount: {{amount}}
Status: {{failureSummary}}

Update billing:
{{billingUrl}}`,
  },
  'billing.balance.low': {
    subject: 'MetaCells balance is low',
    preheader: 'Top up to keep managed AI provider calls running.',
    requiredVariables: ['userName', 'balance', 'threshold', 'billingUrl'],
    text: `Hi {{userName}},

Your MetaCells prepaid balance is low.

Current balance: {{balance}}
Recommended minimum: {{threshold}}

Top up here:
{{billingUrl}}`,
  },
  'channel.connected': {
    subject: '{{channelLabel}} is connected to MetaCells',
    preheader: 'Automations can now use this channel.',
    requiredVariables: ['userName', 'channelLabel', 'connectorName', 'accountLabel', 'settingsUrl'],
    text: `Hi {{userName}},

{{channelLabel}} is connected to MetaCells.

Connector: {{connectorName}}
Account: {{accountLabel}}

Manage channels:
{{settingsUrl}}`,
  },
  'channel.connection_failed': {
    subject: 'MetaCells could not connect {{channelLabel}}',
    preheader: 'Reconnect the channel to keep automations working.',
    requiredVariables: ['userName', 'channelLabel', 'connectorName', 'failureSummary', 'settingsUrl'],
    text: `Hi {{userName}},

MetaCells could not keep {{channelLabel}} connected.

Connector: {{connectorName}}
Status: {{failureSummary}}

Reconnect the channel:
{{settingsUrl}}`,
  },
  'automation.channel_setup_required': {
    subject: 'Finish setup to run {{automationName}}',
    preheader: 'This automation needs connected channels before it can run.',
    requiredVariables: ['userName', 'automationName', 'missingChannels', 'setupUrl'],
    text: `Hi {{userName}},

{{automationName}} needs channel setup before it can run.

Required channels:
{{missingChannels}}

Finish setup:
{{setupUrl}}`,
  },
  'hub.publish.submitted': {
    subject: 'Submitted to MetaCells Hub: {{itemTitle}}',
    preheader: 'Your Hub submission is ready for review.',
    requiredVariables: ['userName', 'itemTitle', 'itemType', 'submissionUrl'],
    text: `Hi {{userName}},

Your {{itemType}} was submitted to MetaCells Hub.

Title: {{itemTitle}}

Track the submission:
{{submissionUrl}}`,
  },
  'hub.publish.failed': {
    subject: 'MetaCells Hub publish failed: {{itemTitle}}',
    preheader: 'The app could not submit this item to Hub.',
    requiredVariables: ['userName', 'itemTitle', 'itemType', 'failureSummary', 'retryUrl'],
    text: `Hi {{userName}},

MetaCells could not submit your {{itemType}} to Hub.

Title: {{itemTitle}}
Status: {{failureSummary}}

Try again:
{{retryUrl}}`,
  },
  'support.ticket.created': {
    subject: 'MetaCells support ticket created: {{ticketId}}',
    preheader: 'We received your debug report.',
    requiredVariables: ['userName', 'ticketId', 'createdAt', 'supportEmail'],
    text: `Hi {{userName}},

We received your MetaCells debug report.

Ticket: {{ticketId}}
Created: {{createdAt}}

You can reply to this email with extra context. Support contact: {{supportEmail}}`,
  },
  'automation.completed': {
    subject: 'MetaCells automation completed: {{automationName}}',
    preheader: 'Your workflow has finished.',
    requiredVariables: ['userName', 'automationName', 'resultSummary', 'runUrl'],
    text: `Hi {{userName}},

Your MetaCells automation completed.

Automation: {{automationName}}
Result: {{resultSummary}}

Open the result:
{{runUrl}}`,
  },
  'automation.failed': {
    subject: 'MetaCells automation failed: {{automationName}}',
    preheader: 'Your workflow could not complete.',
    requiredVariables: ['userName', 'automationName', 'failureSummary', 'runUrl'],
    text: `Hi {{userName}},

Your MetaCells automation could not complete.

Automation: {{automationName}}
Status: {{failureSummary}}

Open the run:
{{runUrl}}`,
  },
};

export function getEmailTemplate(templateId) {
  const normalizedId = String(templateId || '').trim();
  return EMAIL_TEMPLATE_DEFINITIONS[normalizedId] || null;
}

export function listEmailTemplateIds() {
  return Object.keys(EMAIL_TEMPLATE_DEFINITIONS).sort();
}
