---
sidebar_position: 6
---

# Mobile App

The MetaCells mobile app is the operator surface for workflows built in the web app. Builders create reusable workbook and formula packages; mobile users run those packages, provide inputs, review outputs, and approve the next step without editing the workbook itself.

## Role In The Product

- Run installed automations from a phone.
- Submit text, URL, and file inputs to virtual formulas.
- Check run status and results from mobile-triggered workflows.
- Respond to approval and interaction requests created by formulas such as `CONFIRM` and `INTERACT`.
- Return to the app after hosted billing or OAuth setup flows.
- Receive mobile push notifications when production push is configured.

The backend in `apps/app` remains authoritative for auth, channel tokens, workbook execution, billing, files, run state, and push delivery. The mobile app should not store provider tokens locally; OAuth callbacks are completion signals while server-side channel settings remain the token owner.

## Current Integration Points

- Mobile automation run endpoints are protected app surfaces.
- Billing return flows can send a user back to the mobile app after top-up completion.
- Channel OAuth flows can use mobile return targets such as `metacells-mobile-app://oauth?...`.
- Push notification setup is documented in `docs/mobile-push-notifications.md`.
- Virtual formula mobile input/output gaps are tracked in the mobile scheduling and multi-IO docs under `docs/automations/` and `docs/virtual-formulas-multi-io-*.md`.

## User Flow

1. A builder publishes or shares a reusable workflow package.
2. A mobile user installs the workflow.
3. The app checks required inputs and channel readiness.
4. The user runs the workflow with fresh input.
5. The backend executes the workbook or virtual formula run.
6. The user reviews results, downloads generated files, or approves the next action.

![Mobile operator running an installed automation with input, result, and approval cards](/img/docs-ui/mobile-operator.png)

## Formula Examples

Use small formula examples in mobile documentation so users understand what they are running:

```text
=CONFIRM("Approve this customer follow-up?", @A2)
```

Expected mobile behavior: show a pending approval card with the prompt and relevant context.

```text
=RUN_ON("weekday 09:00", @DailyBrief)
```

Expected mobile behavior after durable mobile scheduling exists: show the installed automation's schedule and future run history.

```text
=NEWFORMULA("customer_case_study", @Transcript, @Logo)
```

Expected mobile behavior: ask for the declared inputs, run the package, and show generated outputs when the backend run completes.

## Push Notifications

Production push should use Firebase Cloud Messaging for Android and iOS, with APNs configured through Firebase for iOS. Device tokens and push sending belong in `apps/app`; mobile only registers and refreshes its device token through authenticated app APIs.

Never include Firebase service account JSON, APNs keys, OAuth tokens, or real device tokens in documentation, screenshots, or formula examples.
