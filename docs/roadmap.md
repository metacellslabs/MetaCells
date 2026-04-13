# MetaCells Roadmap

This roadmap reflects the current architecture direction and a practical delivery sequence through the end of 2026.

Roadmap is decided by the maintainer.

Suggestions are welcome but not guaranteed to be implemented.

Estimates are intentionally rough and assume a small team shipping continuously.

## 2026 Q1

Focus: stabilize the core execution model and make the product reliable enough for more ambitious workflow features.

Estimated delivery: 8-10 weeks

- core engine hardening
  - split web and worker responsibilities cleanly
  - durable jobs for AI, file extraction, and channel processing
  - persisted dependency graph and targeted recompute
  - workbook persistence cleanup and execution/runtime separation
- API foundation
  - stable workbook save and compute flows
  - clearer persistence and execution boundaries for future connectors and modules
  - server-side source of truth for compute and AI execution
- baseline performance and reliability
  - reduce unnecessary recompute
  - improve observability for compute, job retries, and worker health

## 2026 Q2

Focus: make cells, worksheets, and workbooks feel like a complete AI-native automation environment instead of only a reactive spreadsheet.

Estimated delivery: 10-12 weeks

- AI workflow primitives
  - parameterised prompt cells
  - multi-step AI pipelines across worksheets
  - reflection and evaluation steps for result checking
  - better handling of files, attachments, and document-based context
- workbook structure improvements
  - clearer worksheet orchestration inside a workbook
  - reusable worksheet patterns for common workflows
  - stronger report generation and structured output flows
- first reusable building blocks
  - formula and skill patterns that can be reused across workbooks
  - initial template/workflow library for repeatable automation use cases

## 2026 Q3

Focus: open the platform beyond the core app through connectors, reusable modules, and ecosystem distribution.

Estimated delivery: 10-14 weeks

- connectors platform
  - cleaner connector model for APIs, email, messaging, databases, and file sources
  - connector-triggered workflows and data ingestion paths
  - export and action hooks back into external systems
  - multi-instance channel support for multiple accounts of the same connector type
    - Phase 1: channel instance foundation
      - Done
        - multiple channel records are already stored in `communicationChannels` rather than a single per-connector slot
        - channel package activation can already create a new channel instance with its own `channelId`
        - channel routing in workbook/help flows already leans on channel label rather than connector type alone
      - In Progress
      - stable channel instance model with separate `channelId`, `connectorId`, `label`, `packageId`, and account fingerprint
      - unique label and dedupe policy for repeated account connections
      - universal persisted connect lifecycle instead of connector-specific in-memory flows
      - explicit separation of normal settings versus secret fields, with masking and non-export rules
      - workbook and formula bindings resolved to channel instances rather than connector type
      - Next
        - formalize the channel instance schema and migration rules
        - make `channelId` the canonical identity across settings, runtime, OAuth, polling, and bindings
        - define secret-field handling and account fingerprint policy per connector type
    - Phase 2: auth and runtime isolation
      - Done
        - connector handlers already support per-channel runtime state such as status, polling metadata, and last-event tracking
        - Instagram already has a per-instance OAuth session and callback flow keyed to a specific channel
      - In Progress
      - shared OAuth framework with per-instance begin/callback/refresh/disconnect handling
      - account discovery and scope tracking after connect
      - per-instance auth, polling cursors, webhook state, retry state, and runtime caches
      - cleanup rules for disconnect/remove, including token, webhook, subscription, and cursor teardown
      - observability keyed by `channelId`, connector type, label, and account identity
      - Next
        - extract a common OAuth contract from Instagram and apply it to Gmail, Google Drive, and other OAuth-capable connectors
        - move polling, webhook, and retry state to explicitly isolated per-instance runtime records
        - add per-instance account discovery, scope persistence, and reconnect status
    - Phase 3: import, rebinding, and reliability polish
      - Done
        - virtual formula import already has a first pass that detects required channels and can auto-activate built-in channel packages
      - In Progress
      - install-time rebinding when imported workbook or formula dependencies do not match local labels
      - package and workbook import flow that can materialize channel dependencies instead of only downloading workbook files
      - stronger UI support for adding another account, reconnecting one instance, and reviewing per-instance status
      - test coverage for multiple same-type accounts, reconnect, rename, import rebinding, and partial auth failure
      - Next
        - extend workbook package manifests to declare channel dependencies explicitly
        - make workbook import run the same dependency planner used by installable formulas
        - finish per-instance UI flows for add another account, reconnect, remove, and rebinding review
- reusable automation modules
  - workbooks that behave more like callable modules with defined inputs and outputs
  - packaging and sharing of reusable worksheet/workbook automations
  - internal registry or hub foundations for private and public components
- ecosystem support
  - external formulas, AI skills, worksheets, and templates
  - versioning and distribution model for ecosystem components

## 2026 Q4

Focus: enterprise readiness, operational scale, and product polish for broader adoption.

Estimated delivery: 10-12 weeks

- enterprise features
  - access control and organization-ready sharing patterns
  - auditability, safer operations, and stronger governance around automation
  - private ecosystem support for internal connectors, skills, and templates
- scaling
  - more predictable worker scaling and queue throughput
  - better cold/warm/hot state separation
  - retention and lifecycle rules for jobs, logs, outputs, and events
- platform polish
  - onboarding templates for common business workflows
  - better observability and admin tooling
  - stronger reliability around long-running and event-driven automations

## By End Of 2026

The expected outcome is a platform where:

- cells can combine formulas, prompts, files, and connectors in one workflow model
- worksheets can represent structured automation pipelines
- workbooks can orchestrate multi-step AI and operational workflows
- reusable modules, templates, and skills can be shared across teams or ecosystems
- the runtime is stable enough for enterprise deployments and larger-scale automation workloads

## Notes

- Q1 work is already substantially underway in the current codebase.
- Q2-Q4 estimates depend on how much effort goes into product polish versus platform depth.
- Ecosystem distribution and enterprise controls can move earlier if partner or customer demand requires it.
- Multi-instance channels depend on a proper package/install contract for workbook, formula, and channel imports rather than workbook-only file download flows.
- A stable OAuth story requires a shared connector framework; provider-specific flows such as Instagram should become implementations of that common contract.
