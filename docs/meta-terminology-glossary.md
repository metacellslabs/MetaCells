# MetaCells Terminology Glossary

## Scope

Human-readable glossary for shared MetaCells terminology across product, engineering, marketing, business planning, and operations.

`registry/business.json` remains the machine-readable glossary for the admin/control-plane surfaces. Keep this document and the registry terms aligned when terminology changes.

## Core Product Terms

### Workbook

A complete MetaCells automation system made of one or more worksheets. A workbook owns runtime state, cells, formulas, files, artifacts, settings context, and execution history.

### Worksheet

A structured pipeline inside a workbook. A worksheet is the grid-level surface where cells, formulas, data, files, and connector calls are composed.

### Cell

The fundamental computation unit for data, formulas, AI calls, files, generated artifacts, and connector operations.

### Formula

A declarative expression that computes a value or invokes runtime behavior. Formulas may be pure calculations or effectful operations, depending on their contract.

### Virtual Formula

A formula-like runtime capability exposed to the workbook without necessarily behaving like a classic spreadsheet function. Virtual formulas often connect to AI, channels, media generation, files, or human-in-the-loop flows.

### Channel

A configured connector to an external system such as email, Google Drive, Google Places, voice/SIP, social platforms, or other APIs.

### Provider

An AI or service backend selected by capability and stable IDs, such as `providerId`, `modelId`, and `capabilityKey`.

### Artifact

A durable generated file, media item, report, export, or runtime output produced by MetaCells.

### Job

A durable background execution unit handled through the jobs backend contract. Jobs should not be tied directly to one queue implementation.

### Runtime

The active execution system that loads workbooks, evaluates formulas, handles patches, tracks jobs, serves files/artifacts, processes channels, and coordinates user-visible state.

### Extension

A packaged capability group, such as formulas, channels, handlers, or skills, that can be enabled through an extension profile or distributed later through Hub.

## Product Surfaces

### MetaCells Runtime

The primary runtime product in `apps/app`. It owns workbook runtime, formula engine, app auth, jobs, files, artifacts, channels, and desktop packaging.

### MetaCells Mobile

The mobile app in `apps/mobile`, including mobile shell, app-store metadata, screenshots, mobile assets, TestFlight, and Android/iOS build tooling.

### MetaCells Hub

The marketplace product in `apps/hub` for solutions, formulas, channels, skills, workbooks, sheets, snippets, and related marketplace content.

### MetaCells Admin

The local-first control plane in `apps/admin` for registry inventory, allowlisted commands, settings metadata, credential presence checks, prompt inventories, quality/test sources, plans, users, finance status, events, and audit logs.

### MetaCells Website

The marketing website in `apps/website`, including website copy, public website media, generated website screenshots, and deployment metadata.

## Marketplace And Content Terms

### Skill

A reusable agent capability with instructions, scripts, templates, or tool workflows.

### Solution

A Hub marketplace item such as a formula, channel, skill, workbook, worksheet, snippet, template, or packaged automation.

### Content Factory

The marketing and social production workflow for turning product positioning into posts, videos, screenshots, formula cards, campaign assets, and launch content.

### Campaign

A bounded marketing push with its own audience, message, assets, channels, and tracking. Campaign source copy belongs under `marketing/`; reusable rendered media belongs under `media/`.

## Operations Terms

### Control Plane

The admin/operator layer that inventories apps, settings, credentials, commands, prompts, quality rules, users, finance status, events, and audit records. The current implementation is `apps/admin` plus `registry/`.

### Registry

Machine-readable project inventory in `registry/`. It describes apps, commands, settings, credentials, media, plans, prompts, quality sources, skills, environments, and business terms.

### Credential Inventory

Metadata describing required credentials, where they are expected, and which app or operation needs them. It must never contain real secret values.

### Runbook

A concrete operational guide for setup, deploy, troubleshooting, release, rollback, or verification. Product-local runbooks live near the owning product; cross-product runbooks live under root `docs/runbooks/` or `quality/runbooks/`.

### Release Gate

The set of checks required before deployment, promotion, or release. Release gates are defined by product runbooks and `quality/` policies.

## Folder Terms

### Product App

A user-facing or operator-facing application under `apps/`, such as `app`, `mobile`, `hub`, `admin`, or `website`.

### Support Service

A standalone service that supports products but is not itself a primary product app, such as search, TTS, shortener, or image generation.

### Lab

A local experiment, vendor checkout, or heavy toolchain that supports exploration or media production but is not core product source.

### Artifact Folder

A local/generated folder such as `.data`, `tmp`, `dist`, `.desktop-runtime`, `.desktop-cache`, `.desktop-tools`, virtual environments, or build outputs. Artifact folders are not sources of truth.
