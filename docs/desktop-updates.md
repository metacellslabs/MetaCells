# Desktop Updates

This document defines the current desktop update channel for `apps/app`.

## Release Channel

Desktop update artifacts are published to:

```text
https://github.com/metacellslabs/metacells-desktop-releases
```

The Tauri updater reads the stable rollout endpoint from:

```text
https://updates.metacells.dev/desktop/{{target}}/{{arch}}/{{current_version}}
```

GitHub Releases still stores the signed artifacts and static `latest.json`. The rollout endpoint
reads that manifest and decides whether a specific desktop install should receive the update.

## Signing

Tauri updater artifacts must be signed. The public key is stored in `src-tauri/tauri.conf.json`.
The private key must remain outside git and must be copied into release automation as one of:

```text
TAURI_SIGNING_PRIVATE_KEY
TAURI_SIGNING_PRIVATE_KEY_PATH
TAURI_SIGNING_PRIVATE_KEY_PASSWORD
```

The local key generated for this workspace is under:

```text
../../credentials/desktop-updater/metacells-desktop-updater.key
```

Local `npm run desktop:dist:tauri:mac` and `npm run desktop:dist:tauri:win` automatically read this
key and pass it to the Tauri child process as `TAURI_SIGNING_PRIVATE_KEY` with an empty
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` when neither `TAURI_SIGNING_PRIVATE_KEY` nor
`TAURI_SIGNING_PRIVATE_KEY_PATH` is already set. CI should still provide the key through repository
secrets.

Do not copy the private key into source files, docs, release notes, logs, or screenshots.

## Build

Build signed desktop packages from `apps/app`:

```sh
npm run build
```

`npm run build` runs the frontend build, then builds the macOS package on macOS and the Windows
package either on Windows or through a configured VMware Fusion Windows guest. The platform-specific
commands remain available when only one bundle is needed:

```sh
npm run build:frontend
npm run desktop:dist:tauri:mac
npm run desktop:dist:tauri:win
npm run desktop:dist:tauri:win:arm64
npm run desktop:dist:tauri:win:x64
```

`npm run desktop:dist:tauri:win` builds both Windows ARM64 and Windows x64 by default. To build a
custom subset, set `METACELLS_WINDOWS_TARGETS=arm64`, `METACELLS_WINDOWS_TARGETS=x64`, or
`METACELLS_WINDOWS_TARGETS=arm64,x64`.

Windows builds need managed desktop runtimes under `.desktop-tools`. Prepare them on the Windows
builder with:

```sh
npm run desktop:tools:win
```

The tool fetches Node and NATS for both `win32-arm64` and `win32-x64`, plus the PostgreSQL Windows
x64 runtime. Windows ARM64 builds use that PostgreSQL x64 runtime through Windows-on-ARM emulation
until a supported PostgreSQL ARM64 runtime is available.

On macOS, set these variables before running `npm run build` to route the Windows build through
VMware Fusion:

```sh
export METACELLS_WINDOWS_VM_VMX="/path/to/Windows.vmwarevm/Windows.vmx"
export METACELLS_WINDOWS_VM_USER="<guest user>"
export METACELLS_WINDOWS_VM_PASSWORD="<guest password>"
export METACELLS_WINDOWS_VM_PROJECT_DIR="Z:\\MetaCells\\apps\\app"
# Optional when Build Tools are installed in a non-default location:
export METACELLS_WINDOWS_VM_VSDEVCMD="C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\Common7\\Tools\\VsDevCmd.bat"
```

`METACELLS_WINDOWS_VM_PROJECT_DIR` must be the path of this checkout as seen from inside the
Windows guest. The guest must have Node, npm, Rust, Tauri prerequisites, and updater signing
credentials configured. For targeted local work, `METACELLS_BUILD_DESKTOP_MAC=0` or
`METACELLS_BUILD_DESKTOP_WINDOWS=0` skips one platform.

With `bundle.createUpdaterArtifacts` enabled, Tauri also emits updater artifacts and matching
`.sig` files. Upload both the installer files and the updater artifacts to the GitHub release.

## Manifest

Generate `latest.json` after updater artifacts and `.sig` files exist:

```sh
node scripts/desktop-release-manifest.cjs \
  --version 0.1.1 \
  --out dist/desktop/latest.json \
  darwin-aarch64=src-tauri/target/release/bundle/macos/MetaCells.app.tar.gz
```

Add one `<platform>=<artifact>` argument for every platform included in the release, for example
`darwin-x86_64`, `darwin-aarch64`, or `windows-x86_64`. Upload `latest.json` last so clients never
see a manifest before the referenced artifacts are available.

## Rollout Autoupdate

Autoupdate rollout is controlled by the dynamic endpoint, not by the static GitHub `latest.json`.

Target rollout sequence:

```text
10% -> 30% -> 100%
```

The desktop shell writes a stable install id to app data as `desktop-install-id` and sends it in the
updater request header:

```text
x-metacells-install-id
```

The rollout service must use this stable id, not IP address or user agent, for bucketing. This keeps
users from jumping in and out of a rollout as networks, devices, or request routing change.

Current worker template:

```text
ops/desktop-update-rollout-worker.mjs
```

Deploy it as a Cloudflare Worker or equivalent edge function behind:

```text
updates.metacells.dev
```

Required rollout service behavior:

1. Return `204 No Content` when the install is not selected or the candidate version is not newer
   than `{{current_version}}`.
2. Return the Tauri dynamic update JSON only when the install is selected.
3. Persist selected installs in KV using a version-scoped key such as
   `desktop:stable:<version>:<install-id>`.
4. Never return a lower version than the caller's current version.
5. Upload `latest.json` to GitHub before increasing rollout percentage.

Rollout environment knobs:

```text
RELEASE_MANIFEST_URL=https://github.com/metacellslabs/metacells-desktop-releases/releases/latest/download/latest.json
ROLLOUT_PERCENT=10
ROLLOUT_KV=<Cloudflare KV binding>
```

Promotion gates:

1. Publish release and keep `ROLLOUT_PERCENT=0`.
2. Smoke-test manual installer and updater path with a test install id or temporary 100% staging
   worker.
3. Set `ROLLOUT_PERCENT=10` and monitor crashes/support reports/update telemetry.
4. Promote to `30` only after the 10% cohort is stable.
5. Promote to `100` only after the 30% cohort is stable.

Do not lower a rollout percentage to remove users from an already assigned version. If a release is
bad, publish a newer fixed version and roll that forward; do not rely on downgrades.

## GitHub Actions

The manual workflow `.github/workflows/desktop-release.yml` builds macOS and Windows packages and
publishes them to `metacellslabs/metacells-desktop-releases`.

Required repository secrets in the source repository:

```text
DESKTOP_RELEASES_TOKEN
TAURI_SIGNING_PRIVATE_KEY
```

`DESKTOP_RELEASES_TOKEN` must be able to create releases and upload assets in
`metacellslabs/metacells-desktop-releases`. Set `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` too if the
private updater key is password-protected. The workflow fails if the requested release version does
not match `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml`.

## Version Gate

Before publishing a release, keep these files on the same SemVer value:

```text
package.json
src-tauri/tauri.conf.json
src-tauri/Cargo.toml
```

Check the version from `apps/app`:

```sh
node scripts/desktop-release-version-check.cjs 0.1.1
```

The workflow runs this check on macOS and Windows before building. Do not create the release tag
until this check passes.

## Local Release Tests

Run the strongest local gate practical before dispatching the release workflow:

```sh
npm run check
npm run build:frontend
npm run typecheck:cell-state
npm run desktop:rollout:test
```

For desktop-specific changes, also run the platform build available on the local machine:

```sh
npm run desktop:dist:tauri:mac
```

On Windows or a Windows runner:

```sh
npm run desktop:dist:tauri:win
```

If a gate cannot run locally, record the skipped gate in release notes and let the GitHub Actions
workflow run it before publish.

## Publish Flow

1. Bump the app version in `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml`.
2. Run `node scripts/desktop-release-version-check.cjs <version>`.
3. Run local tests/build gates.
4. Push the source branch.
5. In GitHub Actions, run `Desktop Release` with `version=<version>` and release notes.
6. Confirm the release exists in `metacellslabs/metacells-desktop-releases`.
7. Confirm the release contains installer artifacts, updater artifacts, `.sig` files, and `latest.json`.
8. Install the previous desktop version and verify Settings > General can detect, install, and
   restart into the new version.

## Website Update

After the GitHub release is published and smoke-tested, update the public website from
`apps/website`:

```sh
node scripts/update-desktop-release-info.mjs --version 0.1.1
node scripts/prepare-public-dist.mjs
```

Then follow `apps/website/RELEASES.md`, `apps/website/DEPLOYMENT.md`, and the
`metacells-website-deploy` skill before pushing the website repository.

## Runtime Behavior

The app exposes two Tauri commands:

- `desktop_check_for_update`
- `desktop_install_update`

The Settings page uses these commands only in the desktop shell. Web deployments do not see the
desktop update controls.

## Smoke Checks

Before publishing `latest.json`, verify:

1. Fresh install starts the bundled backend.
2. The previous desktop version detects the new version.
3. Download and install restarts the app.
4. Existing app data survives the update.
5. Manual reinstall of the previous installer remains available as rollback.
