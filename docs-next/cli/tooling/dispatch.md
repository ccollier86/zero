---
id: zero.cli.tooling.dispatch
type: reference
audience: [developer, agent, operator]
owner: cli-tooling
status: draft
visibility: internal
system: cli-tooling
feature: dispatch
maturity: supported
applies_to: ["2.5.0 development source; publication qualification pending"]
modes: ["Bun package-mode applications", "trusted local development"]
reviewed_against:
  package: "@zero/framework"
  version: "2.5.0"
  commit: "636b1c01b3484317df56ce624c7cd57976ee417c"
  snapshot: dirty
  date: "2026-10-06"
  evidence_level: source-observed
---

# Command Dispatch And Trust Boundaries

[Tooling index](./index.md) · [Documentation index](../../index.md)

The package declares two executable bins: `zero` and `create-zero`.
This checkout dispatches `add`, `build`, `create`, `doctor`, `migrate`, `pdf`,
`plugins`, `sdk` and `update`. The five `zero-*` workstation launchers are installed
separately; they are not npm bins.

```sh
bunx --bun --package @zero/framework zero --help
# Within an app after installation:
bunx --bun zero --help
```

These help examples describe intent; no command was executed for this manual.
`zero --help` / `-h` exits zero; no command prints usage and exits one.
An unknown command prints an error/usage and exits one.

## Native SDKs

The independent [ZeroSwift](https://github.com/ccollier86/zero-swift), [Zero Android](https://github.com/ccollier86/zero-android) and [Zero Rust](https://github.com/ccollier86/zero-rust) repositories are private. The CLI contains reviewed commit IDs. The server package and updater leave client dependencies alone. The workstation command `zero-sdk` accepts the same arguments as `zero sdk`. Older Zero installations including 2.20.3 predate this command.

```sh
zero sdk list --json
zero sdk setup swift
zero sdk setup rust
zero sdk setup android
zero sdk install android ../zero-android
zero sdk verify android ../zero-android
zero sdk install swift ../zero-swift
zero sdk verify swift ../zero-swift
zero sdk install rust ../zero-rust
zero sdk verify rust ../zero-rust
```

- `list` prints the repository, preview version, minimum toolchain and Git revision for each SDK. `setup` prints SwiftPM, Cargo or Android Gradle instructions with full commits. For Kotlin use the Android checkout as a Gradle included build. The CLI accepts both `android` and `kotlin`. The Gradle module requires that checkout at the reviewed revision. Neither needs a network connection or modifies a manifest. Keep reviewed pins in the app's lockfile.
- `install` needs Git access to the selected private repository over HTTPS and an existing parent directory. Configure the workstation's Git credential helper before running. Do not put credentials into arguments. The command stages an independent Git clone in the parent directory, checks that the pin is an ancestor of the fetched `main`, checks out the exact commit in detached mode, verifies it, then moves it to a new destination. A previously created directory or symlink is rejected. To upgrade without disturbing a working tree, use a new destination.
- `verify` checks the local Git root, HEAD and working-tree status at the pinned commit, including untracked files visible to Git. Ignored output is outside that check. It makes no server configuration changes and does not contact GitHub or attest to the state of a deployed app.
- The package command uses the catalog installed in the app. The workstation command ships its own copy with the launchers. Reinstall the launchers after reviewing newer SDK pins. `zero-release` alone leaves the copied catalog unchanged. Check the commit from `list --json` when switching machines.
- Follow the [native auth guide](../../backend/native-auth/index.md) for client registration, callback and scope policy. Rust's desktop and Tauri crates are optional. Keep synthetic fixture features disabled in shipping builds. The SDKs have been tested against disposable 2.20.2 and 2.20.3 servers. Platform acceptance still includes signed OS vaults, browser return and Windows runtime checks.

## Bundled providers

```sh
bunx --bun zero plugins --list
bunx --bun zero plugins setup google github --origin https://app.example.com
bunx --bun zero plugins setup r2 s3
```

Choose any combination of the four adapters. The command prints server
settings, required variable names and exact web callbacks for the supplied
origin. It leaves app configuration, secrets and dependencies untouched.
These providers ship with Zero. For activation see [Guardian](../../backend/guardian/social-login.md)
and [Cloud storage](../../backend/storage/cloud-drives.md). Separately
distributed [plugins](../../plugins/index.md) retain their own setup guides.

## Operational Subcommands

- `zero build`: imports trusted configuration/declarations, prepares required content/assets and bundles the original app entry; writes generated output without opening managed databases. Follow [Build](./build.md).
- `zero doctor`: imports trusted configuration/resources and can inspect existing SQLite files. Follow [Doctor](../doctor/index.md).
- `zero migrate`: system migrations and explicitly targeted app-schema inspection. Follow the [migration CLI](../../backend/migrations/cli.md).
- `zero pdf` (no argument defaults to `status`): reports managed Chromium's executable path; status exits zero when installed and one when absent.
- `zero pdf install`: downloads the pinned browser through the PDF installer.
- `zero pdf install --with-deps`: additionally asks Playwright for Linux OS dependencies; authorize host/package-manager changes separately.
- `zero pdf help`, `--help`, or `-h`: print usage without installing.

The dispatcher owns routing only. Domain parsing, console output, operations and
error exit codes belong to each command. Human CLI errors are not API response
objects. Imported config/modules and inherited process environment remain
trusted execution inputs.

## Related Guides And Next Steps

[Create](./create.md) for new files, [update](./update.md) for dependency-only
changes, [saved releases](./releases.md) for exact branch provenance, and
[configuration](./configuration.md) for invocation defaults.
