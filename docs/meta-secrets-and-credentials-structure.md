# MetaCells Secrets And Credentials Structure

## Scope

Workspace-level rules for organizing secrets, credential files, `.env` files, key material, and credential inventories.

This document is about structure and handling. It must not contain secret values.

## Current Credential Locations

Known local credential surfaces include:

- root `credentials/`
- app-local `.env` and `.env.local` files
- service-local `.env` files
- `.env.example` and `.env.server.example` templates
- `registry/credentials.json`

The real credential files should remain local and untracked. The registry should describe credential requirements and presence checks, not store values.

## Target Layout

```text
credentials/
  README.md
  desktop-updater/
  apple/
  google/
  android/
```

Recommended ownership:

- `credentials/desktop-updater/` - Tauri desktop updater signing keys.
- `credentials/apple/` - App Store Connect keys and Apple-related private key material.
- `credentials/google/` - Google OAuth client secrets and Google API credentials.
- `credentials/android/` - Android signing/upload certificates and Play Console key material.

## Rules

- Do not put real secrets in `docs/`, `media/`, `marketing/`, `business/`, `registry/`, or app source files.
- Do not paste private keys, access tokens, refresh tokens, OAuth client secrets, signing passwords, `.p8`, `.jks`, `.pem`, `.p12`, or service account JSON contents into Markdown.
- Keep app/service `.env.example` files near the code that reads those variables.
- Keep real `.env`, `.env.local`, and similar files ignored.
- Use `registry/credentials.json` only for credential metadata, expected paths, environment variable names, owner app/service, and presence checks.
- Redact secrets in logs, deploy notes, screenshots, session news, and issue reports.
- When rotating a credential, update the inventory metadata and any runbook that names the credential.

## Migration Plan

### Phase 1

- Add a root `credentials/README.md` with these rules when root-level edits are being made.
- Confirm `credentials/` is ignored or otherwise protected in every affected repository.
- Confirm `.env`, `.env.local`, and generated secret files are ignored by each child repo that can see them.

### Phase 2

- Normalize credential subfolders:
  - `credentials/desktop-updater/`
  - `credentials/apple/`
  - `credentials/google/`
  - `credentials/android/`
- Update `registry/credentials.json` expected paths.
- Update deploy/release skills and runbooks that reference old paths.

### Phase 3

- Add a credential presence smoke check to the admin control plane for each required deploy/release operation.
- Keep the check read-only and value-redacted.

## Verification

Before committing any structure change:

```bash
rg -n "BEGIN .*PRIVATE|PRIVATE KEY|client_secret|refresh_token|access_token|password|AuthKey_|\\.p8|\\.jks|\\.pem|\\.p12" docs registry marketing business media apps
```

Review matches manually. Some matches in examples, variable names, or file paths are expected; real values are not.

## Non-Goals

- Do not centralize runtime `.env` files into one global `.env`.
- Do not move credential values into `registry/`.
- Do not make admin credential checks capable of printing secret values.
- Do not commit private key material.
