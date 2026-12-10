# Updating R3 Code

## Sinapta desktop channel

The Sinapta fork ships the Linux x64 AppImage and Windows x64 NSIS installer together from
[`Sinapta-Solutions/SinaBot`](https://github.com/Sinapta-Solutions/SinaBot/releases).
`sinapta-sync-upstreams.yml` merges the R3 `feat/bots-v1` branch and the newest published T3
Nightly tag. On the standard `ubuntu-24.04` runner, it runs `pnpm run bots:compat` and then
`pnpm run check:changed` on the candidate against the exact Sinapta default commit used to
start the sync. Both checks must pass before the workflow uploads the verified candidate and
can fast-forward the default branch. A validation failure or timeout skips integration and
blocks automatic release from that sync. A maintainer must review and integrate changes under
`.github/workflows`.

On a merge conflict, the run summary records the inputs and affected paths. Resolve the
merges on a separate branch in the Sinapta fork, push it, and dispatch the sync workflow with
its full SHA in `resolution_commit`. The resolution must include the current Sinapta tip and
both upstream commits. For this isolated recovery branch, the hosted workflow runs
`check:changed` in place of the local pre-push check.

Failed runs send the run ID and attempt to the SinaBot recovery routine through the
`SINABOT_UPSTREAM_FAILURE_WEBHOOK` Actions secret. The routine checks the run against GitHub
before it acts. Supply the failed run ID in `recovery_of` on recovery dispatches so the
routine can follow those runs without triggering another recovery session.

`sinapta-release-desktop.yml` packages and verifies Windows and Linux from the same commit.
When `SINAPTA_R3_AUTO_RELEASE=true`, a successful sync starts the release workflow. Scheduled
release runs also pick up any source commit that has yet to be published.
For a manual release run, choose the R3 revision and leave `publish` off for a verified draft.

Existing local packages need one installation of a Sinapta release to pick up its channel.
On relaunch, Linux defaults to `$XDG_DATA_HOME/r3code/server` (or
`~/.local/share/r3code/server`) and Windows to `%LOCALAPPDATA%\R3Code\ServerHome`.
An explicit `T3CODE_HOME` still takes precedence.

## Upstream R3 release process

R3 Code uses official T3 Code release tags as merge targets. Developer ID builds check for updates through the standard desktop updater, using the public [R3 Code Releases](https://github.com/rohit3a/r3-code-releases) feed. The local merge updater is available on a maintainer's local build when `~/.r3-code/update-config.json` exists.

## Signed releases

Initialize the public `rohit3a/r3-code-releases` repository with a default branch. The GitHub release tags in this repository point at that branch. The draft notes record the app's exact source commit in the R3 fork. Keep released source commits reachable on the fork, and use a checkout containing the last released source and the release tooling when preparing a new sync.

| Track   | Example tag                          | GitHub release                 | Update manifests                       |
| ------- | ------------------------------------ | ------------------------------ | -------------------------------------- |
| Nightly | `v0.1.14-nightly.20261127.5359.r3.1` | Prerelease                     | `nightly-mac.yml`, `nightly-linux.yml` |
| Stable  | `v0.1.14-r3.1`                       | Regular release, marked Latest | `latest-mac.yml`, `latest-linux.yml`   |

Start at revision `1` for each upstream tag and increment the final number for R3-only fixes. Nightly retains `nightly` as its first SemVer prerelease identifier. The stable feed uses GitHub's Latest regular release. Separate tracks retain the standard desktop migration checks for switching tracks.

### Release on GitHub Actions

Releases build on GitHub's hosted runners, not on a maintainer's machine. The "Release R3 Code" workflow (`release.yml`) in rohit3a/r3-code-releases takes a tag and a pushed rohit3a/t3code commit:

```sh
gh workflow run release.yml -R rohit3a/r3-code-releases \
  -f tag=v0.1.14-nightly.20261128.5413.r3.3 -f commit=<40-hex source sha> -f publish=true
```

- **Linux** (`ubuntu-24.04`) runs the compatibility gate, builds and smoke-tests the AppImage, and creates the draft.
- **macOS** (`macos-26`, for Xcode 26) runs the same gate and builds, signs, notarizes and smoke-tests the app. It then adds its set to that draft.
- **Windows** (`windows-2025`) builds and smoke-tests the unsigned installer beside official T3 Code, then adds its set.
- **Publish** runs only with `publish=true` and only after all three sets are sealed on the draft. With `publish=false` the draft waits for `node scripts/r3-release.ts --publish`, or for a dispatch with `publish=true`.
- **Full test suite** runs alongside for information and never blocks a release.

The repository is public, and every job uses a standard runner label, which GitHub runs free. No job uploads Actions artifacts or uses the Actions cache: jobs hand files to each other through the draft. Never switch a job to a larger runner, which GitHub bills even on public repositories. The Apple signing values below are that repository's Actions secrets, and only the macOS build step reads them. The workflow runs only when dispatched, never for a pull request.

The local commands below still work for building a set by hand.

Use Node 26.13.1, pnpm, the macOS build tools, and an authenticated, current GitHub CLI with release access (distribution packages such as Ubuntu's gh 2.46 omit release asset digests; install gh from https://cli.github.com). Inject the following into the build command environment through your secret provider.

- `APPLE_CERTIFICATE` is the base64 Developer ID Application PKCS#12 for team `BHAM5T9649`.
- `APPLE_CERTIFICATE_PASSWORD` is its password.
- `ASC_KEY_ID` and `ASC_ISSUER_ID` identify the App Store Connect team API key.
- `ASC_PRIVATE_KEY` contains the .p8 text. The script removes its temporary key file when the build finishes.

Run `node scripts/r3-update.ts --dry-run --for-release --tag v0.1.14-nightly.20261127.5359` from the intended release source. When it reaches `ready`, use its reported worktree. Choose a new output directory with an existing parent.

```sh
node scripts/r3-release.ts \
  --tag v0.1.14-nightly.20261127.5359.r3.1 \
  --worktree "$HOME/.r3-code/update-worktrees/v0.1.14-nightly.20261127.5359" \
  --ready-status "$HOME/.t3/userdata/update-status.json" \
  --output-dir /tmp/r3-signed-0.1.14-nightly-r3.1 \
  --dry-run
```

The command verifies the signed and stapled DMG and the app inside the update ZIP, then saves the asset inventory. It contacts Apple's notarization service during the dry run. For a fix on the same upstream base, replace the worktree and status arguments with `--commit <verified-source-sha>`, run the changed-code checks on that source beforehand, and increment the R3 revision. Use a fresh output directory for a new build.

Use the verified output to make a draft. The two GitHub steps use GitHub CLI authentication and require no Apple credentials.

```sh
node scripts/r3-release.ts --draft \
  --tag v0.1.14-nightly.20261127.5359.r3.1 \
  --output-dir /tmp/r3-signed-0.1.14-nightly-r3.1

node scripts/r3-release.ts --publish \
  --tag v0.1.14-nightly.20261127.5359.r3.1 \
  --output-dir /tmp/r3-signed-0.1.14-nightly-r3.1
```

Run `--publish` after approving the exact draft. Omitting all three mode flags builds and creates a draft in one command. Keep the verified output through approval so the publisher can match it to the uploaded assets.

One tag carries a macOS set, a Linux set and a Windows set. Each host builds and drafts its own set from the same source commit. A draft step uploads its set's seal, `r3-release-mac.json`, `r3-release-linux.json` or `r3-release-windows.json`, only after every asset in the set is uploaded and verified. `--publish` refuses the draft until the macOS, Linux and Windows seals are present and every sealed asset matches; Windows builds read their update feed from the newest R3 release, so a release without the Windows set would break them. It also refuses any asset that is not part of a set, so an interrupted upload can never be published. Rerun the same `--draft` command to finish an interrupted set. If an asset of an unsealed set must be replaced, delete it on GitHub first.

### Linux x64

Build the Linux set on a Linux x64 host with Docker, Node 26.13.1, pnpm and the release GitHub CLI login. The build runs in a pinned Ubuntu 24.04 container (`scripts/r3-release/linux-builder.Dockerfile`), so the AppImage needs no glibc newer than upstream's 2.39 whatever the host runs. The image is built on first use, and its pnpm store, Cargo registry and Electron downloads are cached in `~/.cache/r3code-linux-builder`. The smoke test needs `Xvfb`, and `--output-dir` must be on a filesystem that can run the AppImage (not `noexec`, and not one that drops execute bits). No signing credentials exist on Linux.

Use the same tag and source as the macOS set. With the macOS draft's source commit:

```sh
node scripts/r3-release.ts \
  --tag v0.1.14-nightly.20261127.5359.r3.1 \
  --commit <source-sha> \
  --output-dir /tmp/r3-linux-0.1.14-nightly-r3.1 \
  --dry-run

node scripts/r3-release.ts --draft \
  --tag v0.1.14-nightly.20261127.5359.r3.1 \
  --output-dir /tmp/r3-linux-0.1.14-nightly-r3.1
```

The dry run installs dependencies in the container, runs `bots:compat` on the host, builds `R3-Code-Nightly-x86_64.AppImage` (`R3-Code-x86_64.AppImage` on stable) and `nightly-linux.yml`, and verifies the AppImage's version, source commit, desktop entry, `r3code://` handler and R3 feed. It then starts the AppImage under Xvfb with a temporary home and checks that it serves away from port 3773, keeps its data in that home's `.t3`, and never opens the real `~/.t3`. `--worktree` and `--ready-status` work as on macOS. Either host can run `--publish` from its own verified output.

The AppImage has no version in its name, so electron-updater replaces the installed copy in place. Install the first one with `pnpm r3:install-linux /path/to/R3-Code-Nightly-x86_64.AppImage`. It copies the AppImage to `~/Applications/R3-Code.AppImage` and adds an R3 Code launcher to the app menu. R3 runs on T3 Code's data in `~/.t3` (R3-only state sits beside it in `bots.sqlite` and `bots/`), so it replaces official T3 Code on that machine: stop T3 Code before starting R3. Its Electron profile is `~/.config/r3code`, its server compile cache `~/.cache/r3code` and its update downloads `~/.cache/r3code-updater`. It starts its port scan at 3774 and registers only `r3code://`.

Install the first Developer ID DMG manually over the existing R3 Code app. The bundle ID remains `com.rohit3a.r3code`; the data is T3 Code's `~/.t3`. macOS prompts again on first access to protected folders after the signing identity changes. Later updates signed by the same team retain those grants.

### Windows x64 (unsigned)

The Windows set is an unsigned per-user NSIS installer, `R3-Code-<version>-x64.exe`, its blockmap, and electron-updater's Windows channel file, `nightly.yml` (or `latest.yml` on stable), sealed by `r3-release-windows.json`. R3 on Windows updates itself from that channel file like macOS and Linux. The installer is unsigned, so its `app-update.yml` pins no publisher: electron-updater checks the download's sha512 from the channel file but not an Authenticode signature. Windows SmartScreen may still warn on a first manual install. Builds before the channel file existed never update and need one manual install. `--publish` refuses a release without the Windows set, because Windows installs read that channel file from the newest release.

The release workflow's Windows job builds it on a hosted `windows-2025` runner with `node scripts/r3-release-windows.ts`. It builds the installer, installs official T3 Code and then R3 silently, and checks R3's install folder (`%LOCALAPPDATA%\Programs\r3code`), NSIS GUID, uninstall and Start-menu entries, and provenance. It checks the packaged `app-update.yml` is R3's feed on the release channel with no pinned publisher, and runs the build's electron-updater against that file with a stand-in GitHub that serves only this tag on `rohit3a/r3-code-releases`, so the update check must resolve the channel file to this installer's URL, sha512 and size before anything is published. It opens a terminal through the installed node-pty and has the resource monitor sample a process. It starts R3 with a temporary profile and an inherited `T3CODE_HOME` naming that profile's `.t3`, checks that it serves on port 3774 from that `.t3`, then quits and uninstalls it and checks that the real profile's T3 Code data is untouched. It then waits for the draft and attaches its set with `node scripts/r3-release.ts --draft`.

R3 on Windows runs on T3 Code's data in `%USERPROFILE%\.t3` and keeps its Electron profile in `%APPDATA%\r3code`. It installs beside T3 Code's app and never removes it, but only one of them can run on that data at a time. It doesn't add a `t3` command to PATH, so T3 Code's `t3` keeps working, and like T3 Code's installer it doesn't register a URL scheme with Windows. The installer doesn't bundle upstream's WSL runtime. R3's WSL backend is untested and not yet separated from T3 Code's.

## Local maintainer updater

### Commands

Run these from the R3 fork with the repository’s pinned Node and pnpm versions.

| Task                                                   | Command                                                                                                          |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Check upstream and publish release notes to the banner | `node scripts/r3-update.ts --check`                                                                              |
| Prepare a nightly update                               | `node scripts/r3-update.ts --dry-run --channel nightly`                                                          |
| Prepare a specific release                             | `node scripts/r3-update.ts --dry-run --tag v0.1.14-nightly.20261127.5359`                                        |
| Install after preparation                              | `node scripts/r3-update.ts --yes --tag v0.1.14-nightly.20261127.5359`                                            |
| Reuse a DMG built from that sync commit                | `node scripts/r3-update.ts --yes --tag v0.1.14-nightly.20261127.5359 --skip-build /absolute/path/to/R3-Code.dmg` |
| Restore the previous version                           | `node scripts/r3-update.ts --rollback`                                                                           |
| Restore a particular backup                            | `node scripts/r3-update.ts --rollback "$HOME/.r3-code/backups/<backup-directory>"`                               |
| Read updater status                                    | `node scripts/r3-update.ts --status`                                                                             |

Nightly follows official stable releases and nightly builds. Use `--channel stable` to evaluate only stable tags. An explicit tag lets you rebuild the same version to bring in fork changes. To replace a legacy build that lacks the run-admission guard, close R3 Code normally after its work finishes, then start the installation. The first successful install enables the banner on the local R3 desktop. The banner uses the installed release’s sync worktree to start later updates, so switching branches in your regular checkout does not affect it.

The updater merges in `~/.r3-code/update-worktrees/<tag>` on `sync/<tag>`. If a merge stops, read the worktree path and conflicts in the status report. Resolve conflicts and commit there, then rerun the same dry run. Build outputs live under `/tmp/r3-code-dist/`. An artifact from a successful dry run is reused for the same commit and smoke-tested again. Add `--push` to fast-forward and push `feat/bots-v1` after health verification. Check that branch out elsewhere only after the fast-forward.

On Linux x64 the updater builds the AppImage in the release container, installs it at `~/Applications/R3-Code.AppImage` with the previous copy kept beside it until the new one is healthy, and relaunches it as a systemd user unit. `--skip-build` takes an AppImage instead of a DMG.

The install command returns after submitting a launchd job, or a systemd user unit on Linux. See `~/.r3-code/update.log` and `~/.t3/userdata/update-status.json` for the result. The job reads the port from the R3 server runtime record, verifies the process and version, and waits for threads, provider work, approvals, and handoffs to settle. Backups are retained in `~/.r3-code/backups/`. A failed startup restores both databases. A manual restore also restores the state database when migration code or the recorded schema changed, so work created after that backup can be lost.

### Keep the same signing identity

On the Mac that builds R3, run `bash scripts/r3-signing-setup.sh` once. It creates **R3 Code Local Signing** with a code-signing extended key usage, imports the certificate and key into the login keychain, and sets user-domain trust for code signing. Approve the keychain or user-trust prompt when macOS asks. Keep the certificate and private key to preserve the app’s identity across builds.

Set `R3_CODESIGN_IDENTITY="R3 Code Local Signing"` when running the updater or building an R3 artifact directly. The updater remembers the name for banner-initiated builds. An unset identity results in an ad hoc signature. Local signing supports local permission continuity. Distribution to other Macs requires the appropriate Apple signing and notarization.

## Refresh the upstream-sync bot

With R3 Code closed, run `node scripts/r3-migrate-upstream-sync.ts --apply`. The migration refreshes the existing `@upstream-sync` identity and playbook and updates linked schedules that still use the old updater commands. It preserves the bot’s other playbooks and memory. It is safe to rerun.

The scheduled bot checks its configured upstream track, prepares the sync, and drafts the signed R3 release. It asks for approval before publishing. Use the bot’s **Release an R3 Code Fix** playbook for a fork-only revision.
