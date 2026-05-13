# RFC: Builder Preview Monetization and Onboarding

| Field | Value |
| --- | --- |
| Status | Proposed |
| Owner | MetaCells product/runtime |
| Last updated | 2026-05-13 |
| Phase | Builder Preview |
| Primary surfaces | Onboarding, templates, workflow cloning, AI runtime credits, builder plans |

## Summary

This RFC defines the monetization and onboarding strategy for MetaCells during
the Builder Preview phase.

MetaCells should not behave like a traditional SaaS product at this stage. The
goal is not to maximize short-term revenue, enforce seat-based pricing, or push
users into subscriptions before they understand the product. The goal is to grow
an experimental AI-native builder ecosystem where users can discover what
MetaCells is for by building, cloning, remixing, running, and saving workflows.

MetaCells should be positioned as:

- an experimental AI-native builder platform
- a visual operational AI workspace
- an evolving builder environment
- a composable workflow system

The Builder Preview business model should optimize for learning and retention
before revenue extraction.

## Primary Goals

During Builder Preview, the primary goals are:

1. repeated intentional usage
2. workflow experimentation
3. discovering sticky use cases
4. attracting builders and remixers
5. learning from user behavior
6. reducing friction to first value

Revenue matters, but it is not the first optimization target. A builder who
returns, clones a workflow, modifies it, runs it repeatedly, and saves a useful
system is more valuable at this stage than a user who converts early but never
builds anything durable.

## Non-Goals

This RFC does not propose:

- aggressive paywalls
- trial expiration pressure
- seat-based SaaS language
- enterprise pricing structures
- immediate subscription requirements
- manual sales-led onboarding
- DM-based onboarding funnels

These patterns add friction before users understand the value of a new category.
MetaCells is still teaching users what an AI-native visual workflow workspace can
be. Monetization should support that discovery, not interrupt it.

## Product Philosophy

MetaCells should maximize experimentation before revenue optimization.

Builders tolerate rough edges when the value is high, the system feels alive, and
they can shape something useful quickly. Builder Preview should lean into that
identity. The product does not need to feel finished; it needs to feel powerful,
responsive, and worth returning to.

Rapid iteration is part of the product identity. New templates, workflows,
connectors, formulas, AI behaviors, and runtime improvements should make the
platform feel like an evolving environment rather than a static application.

Friction should be removed wherever possible. Users should be able to start from
a useful workflow, run it, inspect the result, modify it, and save their own
version without asking for access, booking a call, or choosing a paid plan.

Self-serve onboarding is preferred over manual onboarding. The product should use
templates, starter workflows, examples, contextual defaults, and visible remix
paths to help users reach first value independently.

## Builder Credits Philosophy

Builder credits are the right early abstraction because they connect
monetization to real AI runtime cost without forcing traditional SaaS behavior
too early.

Credits should feel like:

- fuel
- runtime capacity
- creative energy

Credits should not feel like:

- punishment
- restriction
- quota pressure

The system should provide generous builder credits during the preview phase.
Users need enough room to experiment, fail, retry, remix, and reach a meaningful
outcome before they are asked to pay. Credits should control AI cost while still
communicating abundance.

Recommended UX wording:

- "Includes builder credits"
- "Start experimenting instantly"
- "Early builders receive extra AI credits"
- "Continue building without limits"

Avoid wording that makes credits feel like a warning, countdown, or penalty.
Builder credits should be framed as the runtime energy that lets users keep
creating.

## Onboarding Strategy

Onboarding should move users into action quickly.

The first experience should prioritize:

- instantly usable workflows
- templates that demonstrate clear outcomes
- workflow cloning
- remixing
- guided but optional setup
- visible examples of what can be built
- fast first AI runs

Templates should accelerate discovery. A user should be able to open a workflow,
understand what it does, run it with minimal setup, and modify it into something
personal.

Cloning and remixing should be treated as core activation behavior, not secondary
sharing features. A cloned workflow is the beginning of ownership.

Avoid DM-based onboarding funnels. Direct conversations can still help with
research, support, and founder-led learning, but they should not be required for
users to experience the product. Builder Preview should produce a self-serve
learning loop inside the product itself.

## Monetization Timing

Monetization should happen after users have invested in the workspace.

Charge after signals such as:

- repeated usage
- workflow cloning
- remixing
- saved systems
- user investment
- ownership moments

An ownership moment is a point where the user begins to treat a workflow or
system as theirs. Examples include:

- saving workflows
- modifying workflows
- connecting AI providers
- exporting outputs
- repeated workflow execution
- creating reusable systems

Do not paywall before emotional activation.

Emotional activation happens when the user feels that MetaCells helped them make
something useful, personal, reusable, or surprising. Before that moment, payment
pressure is more likely to reduce learning than increase revenue.

## Suggested Early Model

The early model should be simple, builder-oriented, and flexible enough to change
as usage patterns become clearer.

## Free Builder

Free Builder should include enough capacity for meaningful experimentation.

It should support:

- generous starter credits
- workflow cloning
- remixing
- public workflows
- initial AI runs
- template exploration
- saving early workflows

The purpose of Free Builder is activation, behavioral learning, and ecosystem
growth. It should answer the question: "Can this user discover a use case worth
returning to?"

## Builder Pro

Builder Pro should expand runtime and ownership capacity for users who are
already building.

It should support:

- larger limits
- more runtime
- private systems
- premium models
- exports
- background runs
- advanced workflows
- higher AI credit capacity

Builder Pro should feel like more power for people who have already found value,
not a gate in front of first value.

## Early Builder / Founder Tier

The Early Builder or Founder tier should reward users who join during the
experimental phase and actively shape the product.

It may include:

- discounted pricing
- extra credits
- priority fixes
- early access features
- builder badge
- direct influence on product direction

This tier should be positioned as participation in the emerging builder
ecosystem, not as an enterprise contract.

## AI Cost Control

Generosity still needs operational discipline. Builder Preview should control AI
costs through runtime-aware limits rather than hard conversion pressure.

Cost controls may include:

- credits tied to model/runtime cost
- sensible defaults for model selection
- lightweight warnings before expensive runs
- abuse detection
- per-workflow execution limits where needed
- visibility into credit usage after value has been demonstrated
- incentives to connect user-owned AI providers for heavier usage

The product should avoid surprising costs for both MetaCells and users. The
right pattern is transparent runtime capacity, not hidden throttling or sudden
blocking.

## Strategic Notes

MetaCells should prioritize self-serve templates and workflows over manual
funnels. The product itself should teach users what to do next.

Workflow templates should be:

- instantly usable
- easy to inspect
- easy to clone
- easy to remix
- connected to concrete outcomes
- diverse enough to reveal multiple use cases

The platform should encourage public examples, remixable systems, and reusable
workflow patterns. Builder adoption will likely come from seeing something
working, copying it, modifying it, and making it useful for a personal or
business context.

## Metrics to Optimize

Builder Preview should not be judged primarily by traditional SaaS KPIs such as
seat expansion, enterprise pipeline, trial conversion pressure, or immediate
average revenue per account.

The most important metrics are:

- repeated intentional usage
- workflow remixes
- template cloning
- return sessions
- created systems
- experimental behavior
- retained builders
- saved workflows
- repeated workflow execution
- public workflow creation
- private workflow creation after activation

These metrics reveal whether MetaCells is becoming a place where builders return
to create operational AI systems.

## Decision Principles

When choosing between monetization options during Builder Preview, prefer the
option that:

- increases meaningful experimentation
- helps users reach first value faster
- protects AI runtime cost without creating fear
- encourages cloning and remixing
- rewards repeated use
- preserves optionality while the product category is still forming
- teaches the team which workflows are becoming sticky

Avoid choices that:

- block users before they understand the product
- make credits feel punitive
- force enterprise language into a builder product
- require manual onboarding as the main path to activation
- optimize revenue before retention is understood

## Open Questions

- Which workflows produce the strongest ownership moments?
- How many credits are enough for meaningful experimentation without waste?
- Which templates create the highest rate of return sessions?
- When do users naturally want private systems, exports, or background runs?
- Which signals best predict retained builders?
- How should user-owned AI provider connections affect credit limits and plan
  boundaries?

## Conclusion

Builder Preview monetization should be practical, generous, and learning-driven.
MetaCells is still discovering its sharpest use cases and its most committed
builder profiles. The product should invite experimentation, make remixing
natural, and let users reach meaningful outcomes before monetization becomes
prominent.

The strategy is to grow an experimental AI builder ecosystem first, then layer
monetization onto proven ownership moments.
