#!/bin/bash
# Local, project-isolated native compilation. Does not install, launch, sign for
# distribution, change portal signing assets, upload, or submit an app.
# See the native build notes in README.md.
set -euo pipefail

DITHAR_PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
DITHAR_BUILD_TARGET="${1:-help}"
DITHAR_BUILD_PLAN="${2:-}"

case "$DITHAR_BUILD_TARGET" in
  help|-h|--help)
    cat <<'HELP'
Usage: bash scripts/native-build.sh TARGET [--plan]

Targets:
  ios-simulator          Release simulator .app with embedded JS; no launch
  ios-archive-unsigned   Unsigned device .xcarchive; not an App Store upload
  ios-archive-existing   Device archive with existing local development signing
  android-preview        Standalone Release APK with Expo's public debug key
  android-debug          Debug APK; Metro is required when running it
  verify                 ios-simulator and android-preview, sequentially

--plan prints the build plan without acquiring the shared lock or writing files.
Run on the authorized Mac after source sync and native build coordination.
Uses .local/native-toolchain/env.sh and /tmp/dot-ios-build.lock.
HELP
    exit 0
    ;;
  ios-simulator|ios-archive-unsigned|ios-archive-existing|android-preview|android-debug|verify) ;;
  *) printf 'Unknown native build target: %s\n' "$DITHAR_BUILD_TARGET" >&2; exit 64 ;;
esac

if [[ "$DITHAR_BUILD_PLAN" != "" && "$DITHAR_BUILD_PLAN" != "--plan" ]] || [[ $# -gt 2 ]]; then
  printf 'Only the optional --plan flag is supported.\n' >&2
  exit 64
fi

DITHAR_ENV_FILE="$DITHAR_PROJECT_ROOT/.local/native-toolchain/env.sh"
if [[ -f "$DITHAR_ENV_FILE" ]]; then
  # This project-local file contains paths only, not signing credentials.
  # shellcheck source=/dev/null
  source "$DITHAR_ENV_FILE"
elif [[ "$DITHAR_BUILD_PLAN" != "--plan" ]]; then
  printf 'Missing project toolchain: %s\nSee README.md.\n' "$DITHAR_ENV_FILE" >&2
  exit 69
fi

exec python3 - "$DITHAR_PROJECT_ROOT" "$DITHAR_BUILD_TARGET" "$DITHAR_BUILD_PLAN" <<'PY'
import datetime
import hashlib
import json
import os
from pathlib import Path
import platform
import plistlib
import re
import secrets
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import time
from urllib.parse import urlsplit
import zipfile


class BuildFailure(Exception):
    pass


class BuildInterrupted(BuildFailure):
    pass


class BuildLock:
    """Atomic shared directory lock; never guesses that another owner is stale."""

    def __init__(self, path):
        self.path = Path(path)
        self.token = f"dithar-native:{os.getpid()}:{secrets.token_hex(16)}"
        self.fd = None
        self.identity = None
        self.owned = False

    def acquire(self):
        try:
            os.mkdir(self.path, 0o700)
        except FileExistsError:
            raise BuildFailure(
                "Shared native build slot is occupied. Coordinate with its owner; "
                "this script will not clear or replace the lock."
            )
        # Hold the directory descriptor so file cleanup cannot follow a replaced
        # path into a different task's directory.
        self.fd = os.open(self.path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        info = os.fstat(self.fd)
        self.identity = (info.st_dev, info.st_ino)
        self.owned = True
        for name in ("owner", "task-id"):
            descriptor = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                                 0o600, dir_fd=self.fd)
            with os.fdopen(descriptor, "w") as handle:
                handle.write(self.token + "\n")
                handle.flush()
                os.fsync(handle.fileno())

    def release(self):
        if not self.owned or self.fd is None:
            return
        try:
            current = os.stat(self.path, follow_symlinks=False)
            if not stat.S_ISDIR(current.st_mode) or (current.st_dev, current.st_ino) != self.identity:
                print("Lock path changed; leaving it untouched.", file=sys.stderr)
                return
            for name in ("owner", "task-id"):
                try:
                    descriptor = os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=self.fd)
                except FileNotFoundError:
                    # A partial acquisition is ours only when no unexpected file
                    # has appeared. It is safer to retain an uncertain lock.
                    print("Lock marker missing; retaining lock for owner inspection.", file=sys.stderr)
                    return
                with os.fdopen(descriptor) as handle:
                    if handle.read(4096).strip() != self.token:
                        print("Lock ownership changed; leaving it untouched.", file=sys.stderr)
                        return
            for name in ("owner", "task-id"):
                os.unlink(name, dir_fd=self.fd)
            current = os.stat(self.path, follow_symlinks=False)
            if (current.st_dev, current.st_ino) == self.identity:
                try:
                    os.rmdir(self.path)
                except OSError:
                    print("Owned lock has unexpected contents; directory retained.", file=sys.stderr)
        except FileNotFoundError:
            pass
        finally:
            os.close(self.fd)
            self.fd = None
            self.owned = False


root = Path(sys.argv[1]).resolve()
target = sys.argv[2]
plan_only = sys.argv[3] == "--plan"
mobile = root / "apps/mobile"
configuration = json.loads((mobile / "app.json").read_text())["expo"]
package = json.loads((mobile / "package.json").read_text())
ios_requested = target in ("ios-simulator", "ios-archive-unsigned", "ios-archive-existing", "verify")
android_requested = target in ("android-preview", "android-debug", "verify")
existing_signing = target == "ios-archive-existing"
configured_team = configuration["ios"].get("appleTeamId")
requested_team = os.environ.get("DITHAR_APPLE_TEAM_ID")
signing_team = requested_team or configured_team
api_value = os.environ.get("EXPO_PUBLIC_API_URL", "")
api = urlsplit(api_value)
api_https = bool(api_value and api.scheme == "https" and api.hostname and not api.username
                 and not api.password and api.path in ("", "/") and not api.query and not api.fragment)
ads_environment_keys = (
    "DITHAR_ADS_MODE", "DITHAR_ADMOB_ANDROID_APP_ID", "DITHAR_ADMOB_IOS_APP_ID",
    "DITHAR_ADMOB_ANDROID_BANNER_ID", "DITHAR_ADMOB_IOS_BANNER_ID",
    "DITHAR_ADS_ACCOUNT_APPROVED", "DITHAR_ADS_APPS_APPROVED", "DITHAR_ADS_APP_ADS_VERIFIED",
    "DITHAR_ADS_PRIVACY_REVIEWED", "DITHAR_ADS_UMP_CONFIGURED", "DITHAR_ADS_PRIVACY_URL",
    "DITHAR_RELEASE_BUILD", "EAS_BUILD_PROFILE",
)
ads_mode = os.environ.get("DITHAR_ADS_MODE", "disabled")
if ads_mode not in ("disabled", "test", "live"):
    raise SystemExit("DITHAR_ADS_MODE must be disabled, test or live.")
ads_source_digest = hashlib.sha256()
for relative in ("app.json", "app.config.js", "react-native.config.js", "config/ads.cjs",
                 "config/google-skadnetwork.json",
                 "package.json", "package-lock.json"):
    ads_source_digest.update(relative.encode() + b"\0")
    ads_source_digest.update(hashlib.sha256((mobile / relative).read_bytes()).digest())
ads_source_digest.update(json.dumps({key: os.environ[key] for key in ads_environment_keys if key in os.environ},
                                    sort_keys=True).encode())

plan = {
    "target": target,
    "project": str(root),
    "expo": package["dependencies"]["expo"],
    "reactNative": package["dependencies"]["react-native"],
    "bundleIdentifier": configuration["ios"]["bundleIdentifier"],
    "androidPackage": configuration["android"]["package"],
    "sharedLock": "/tmp/dot-ios-build.lock",
    "outputRoot": str(root / ".local/native-builds"),
    "sourceStrategy": "isolated source snapshot; pinned npm ci; Expo prebuild",
    "verification": ["typecheck", "lint", "core tests", "search tests", "app boundary tests",
                     "ads lifecycle/config tests", "ads preflight", "native ads config introspection"],
    "androidWorkManagerGates": ["post-prebuild-exact-rule", "actual-apk-public-no-arg-constructor"] if android_requested else [],
    "advertisingMode": ads_mode,
    "advertisingSourceAndEnvironmentSha256": ads_source_digest.hexdigest(),
    "advertisingPackage": package["dependencies"].get("react-native-google-mobile-ads"),
    "androidVariant": ("debug-requires-metro" if target == "android-debug" else "release-with-template-debug-key") if android_requested else None,
    "backendConfiguredWithHttpsOrigin": api_https,
    "launchesOrChangesSimulators": False,
    "iosSigningMode": ("existing-local-development-assets" if existing_signing else "unsigned-preview") if ios_requested else None,
    "appleTeamIdentifier": signing_team if existing_signing else None,
    "requestsProvisioningChanges": False,
    "distributionReady": False,
    "uploadsOrSubmits": False,
}
if plan_only:
    print(json.dumps(plan, indent=2))
    sys.exit(0)

sys.path.insert(0, str(root / "scripts/native-smoke"))
from owned_process import require_waitid, stop_group, wait_exit

if platform.system() != "Darwin":
    raise SystemExit("Run native builds on the authorized Mac. --plan is available on any host.")
require_waitid()
if existing_signing:
    if not signing_team or not re.fullmatch(r"[A-Z0-9]{10}", signing_team):
        raise SystemExit("Existing-assets archive requires a verified ios.appleTeamId or DITHAR_APPLE_TEAM_ID.")
    if configured_team and requested_team and configured_team != requested_team:
        raise SystemExit("Requested Apple team differs from source configuration; reconcile before signing.")
if not (mobile / "package-lock.json").is_file():
    raise SystemExit("Missing mobile package-lock.json; refusing an unpinned dependency install.")
if not str(package["dependencies"]["expo"]).lstrip("~^").startswith("58."):
    raise SystemExit("This script was reviewed for Expo 58. Review native requirements before another SDK.")
for tool in ("node", "npm") + (("xcodebuild", "pod") if ios_requested else ()):
    if not shutil.which(tool):
        raise SystemExit(f"Required tool missing after loading project environment: {tool}")
if android_requested:
    sdk = Path(os.environ.get("ANDROID_SDK_ROOT", ""))
    required = ["platforms/android-37.0/package.xml", "build-tools/37.0.0/package.xml",
                "ndk/27.1.12297006/package.xml", "cmake/3.30.5/package.xml"]
    for relative in required:
        if not (sdk / relative).is_file():
            raise SystemExit(f"Required official SDK component missing: {relative}")

os.umask(0o077)
lock = BuildLock("/tmp/dot-ios-build.lock")
active_process = None
run_directory = None
receipt = {**plan, "startedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
           "status": "starting", "stages": [], "artifacts": []}


def save_receipt():
    if run_directory is None:
        return
    temporary = run_directory / "build.json.tmp"
    temporary.write_text(json.dumps(receipt, indent=2) + "\n")
    temporary.replace(run_directory / "build.json")


def stop_owned_process():
    return stop_group(active_process, term_grace=15, reap_timeout=10)


def interrupted(signum, _frame):
    raise BuildInterrupted(f"Build interrupted by signal {signum}.")


def run_stage(name, command, cwd, timeout=1200):
    global active_process
    logfile = run_directory / f"{len(receipt['stages']) + 1:02d}-{name}.log"
    stage = {"name": name, "status": "running", "log": str(logfile),
             "startedAt": datetime.datetime.now(datetime.timezone.utc).isoformat()}
    receipt["stages"].append(stage)
    save_receipt()
    print(f"Starting {name}. Log: {logfile}", flush=True)
    started = time.monotonic()
    try:
        with logfile.open("w") as output:
            active_process = subprocess.Popen(command, cwd=cwd, env=build_environment,
                                              stdout=output, stderr=subprocess.STDOUT,
                                              start_new_session=True)
            if wait_exit(active_process, timeout) is None:
                raise BuildFailure(f"{name} exceeded its {timeout}s limit; see {logfile}.")
        if not stop_owned_process():
            raise BuildFailure(f"{name} lost process group ownership; see {logfile}.")
        code = active_process.returncode
        active_process = None
        stage["exitCode"] = code
        stage["status"] = "passed" if code == 0 else "failed"
        if code:
            raise BuildFailure(f"{name} failed with exit {code}; see {logfile}.")
        print(f"Passed {name}.", flush=True)
    except BuildInterrupted:
        stage["status"] = "interrupted"
        raise
    except Exception:
        stage["status"] = "failed"
        raise
    finally:
        lost_group = False
        if active_process is not None:
            lost_group = not stop_owned_process()
            if not lost_group:
                active_process = None
        if lost_group:
            stage["status"] = "failed"
        stage["elapsedSeconds"] = round(time.monotonic() - started, 2)
        save_receipt()
        if lost_group:
            raise BuildFailure(f"{name} lost process group ownership; shared lock retained.")


def snapshot_source(destination):
    """Snapshot clean, exact tracked blobs; see README.md."""
    git_environment = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    git_environment.update({"GIT_OPTIONAL_LOCKS": "0", "LC_ALL": "C"})

    def git(*arguments):
        result = subprocess.run(["git", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
                                 "-C", str(root), *arguments], env=git_environment,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30)
        if result.returncode:
            raise BuildFailure("Native source snapshot requires a readable Git worktree.")
        return result.stdout

    if Path(os.fsdecode(git("rev-parse", "--show-toplevel").rstrip(b"\n"))).resolve() != root:
        raise BuildFailure("Native source snapshot must start at the Git worktree root.")
    commit = git("rev-parse", "HEAD").decode("ascii").strip()
    if git("status", "--porcelain=v1", "-z", "--untracked-files=no"):
        raise BuildFailure("Native source snapshot requires a clean tracked index and worktree.")
    inventory = git("ls-files", "--stage", "-z")
    fixture_relative = Path("services/search/test/fixtures/aya-catalog-synthetic.json")
    excluded_directories = {".git", ".local", "node_modules", "dist", ".expo", "evidence"}
    signing_suffixes = {".p8", ".p12", ".pfx", ".mobileprovision", ".provisionprofile", ".jks", ".keystore", ".key", ".pem"}
    selected = []
    for entry in inventory.split(b"\0"):
        if not entry:
            continue
        metadata, encoded_path = entry.split(b"\t", 1)
        mode, object_id, stage = metadata.decode("ascii").split()
        relative = Path(os.fsdecode(encoded_path))
        if relative.is_absolute() or not relative.parts or any(part in (".", "..") for part in relative.parts):
            raise BuildFailure("Unsafe path in tracked source inventory.")
        if relative != fixture_relative and (any(part in excluded_directories for part in relative.parts[:-1])
                or relative.parts[:3] in (("apps", "mobile", "ios"), ("apps", "mobile", "android"))):
            continue
        if relative.name == ".git" or relative.name == ".DS_Store" or relative.name.startswith(".env"):
            continue
        if relative.suffix.lower() in signing_suffixes:
            raise BuildFailure(f"Tracked signing/credential file is not a native source input: {relative}")
        if stage != "0" or mode not in ("100644", "100755"):
            raise BuildFailure(f"Tracked source must be a regular file, without links or submodules: {relative}")
        if len(object_id) not in (40, 64) or any(value not in "0123456789abcdef" for value in object_id):
            raise BuildFailure("Invalid tracked source object identity.")
        selected.append((relative, mode, object_id))
    if fixture_relative not in [relative for relative, _, _ in selected]:
        raise BuildFailure(f"Required journey fixture must be a tracked regular source file: {fixture_relative}")
    if destination.exists() or any(parent.is_symlink() for parent in (destination, *destination.parents)):
        raise BuildFailure("Native source snapshot destination must be new and have no linked parents.")
    destination.mkdir(parents=True, exist_ok=False)
    digest = hashlib.sha256()
    fixture_receipt = None
    for relative, mode, object_id in selected:
        # Open every source path component without following links. A worktree
        # file changed behind Git's assume-unchanged flag still fails the blob check.
        descriptors = []
        try:
            descriptors.append(os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW))
            for part in relative.parts[:-1]:
                descriptors.append(os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                                           dir_fd=descriptors[-1]))
            descriptor = os.open(relative.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK,
                                 dir_fd=descriptors[-1])
            with os.fdopen(descriptor, "rb") as handle:
                if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
                    raise BuildFailure(f"Tracked source is not a regular file: {relative}")
                data = handle.read()
        except OSError as error:
            raise BuildFailure(f"Tracked source path is missing or linked: {relative}") from error
        finally:
            for descriptor in reversed(descriptors):
                os.close(descriptor)
        algorithm = "sha1" if len(object_id) == 40 else "sha256"
        actual_object = hashlib.new(algorithm, b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()
        if actual_object != object_id:
            raise BuildFailure(f"Tracked source bytes changed or use an unsupported checkout filter: {relative}")
        target_path = destination / relative
        target_path.parent.mkdir(parents=True, exist_ok=True)
        with target_path.open("xb") as handle:
            handle.write(data)
        target_path.chmod(0o755 if mode == "100755" else 0o644)
        content_digest = hashlib.sha256(data)
        digest.update(relative.as_posix().encode() + b"\0")
        digest.update(content_digest.digest())
        if relative == fixture_relative:
            fixture_receipt = {"path": relative.as_posix(), "bytes": len(data), "sha256": content_digest.hexdigest()}
    if (git("rev-parse", "HEAD").decode("ascii").strip() != commit or
            git("ls-files", "--stage", "-z") != inventory or
            git("status", "--porcelain=v1", "-z", "--untracked-files=no")):
        raise BuildFailure("Tracked source changed while the native snapshot was being copied.")
    return {"fileCount": len(selected), "sha256": digest.hexdigest(), "gitCommit": commit,
            "inputContract": "clean-tracked-blobs-with-one-declared-fixture",
            "trackedInventorySha256": hashlib.sha256(inventory).hexdigest(),
            "requiredTestFixtures": [fixture_receipt]}


def record_file(path, kind):
    receipt["artifacts"].append({"path": str(path), "kind": kind,
                                 "bytes": path.stat().st_size,
                                 "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                                 "distributionReady": False})


def inspect_ios_archive_versions(archive, expo_configuration):
    """Compare the produced app metadata with the resolved Expo 58 config."""
    archived_apps = list((archive / "Products/Applications").glob("*.app"))
    if len(archived_apps) != 1:
        raise BuildFailure("Expected one app in the iOS archive.")
    archived_app = archived_apps[0]
    with (archived_app / "Info.plist").open("rb") as handle:
        archived_info = plistlib.load(handle)
    ios_configuration = expo_configuration.get("ios") or {}
    # Match the pinned Expo 58 config-plugins/ios/Version implementation.
    # ios.version overrides version; getBuildNumber defaults to the string "1".
    version = ios_configuration.get("version") or expo_configuration.get("version") or "1.0.0"
    build_number = ios_configuration.get("buildNumber") or "1"
    for key, expected in (("CFBundleShortVersionString", version),
                          ("CFBundleVersion", build_number)):
        actual = archived_info.get(key)
        if not isinstance(expected, str) or not expected:
            raise BuildFailure(f"Resolved Expo configuration has an invalid value for {key}.")
        if not isinstance(actual, str) or actual != expected:
            raise BuildFailure(
                f"Archived app {key} differs from resolved Expo configuration: "
                f"expected {expected!r}, found {actual!r}."
            )
    return archived_app, archived_info, {
        "CFBundleShortVersionString": archived_info["CFBundleShortVersionString"],
        "CFBundleVersion": archived_info["CFBundleVersion"],
        "versionSource": ("ios.version" if ios_configuration.get("version") else
                          "version" if expo_configuration.get("version") else "expo-sdk-58-default"),
        "buildNumberSource": "ios.buildNumber" if ios_configuration.get("buildNumber") else "expo-sdk-58-default",
        "matchesExpoConfiguration": True,
    }


def entitlement_value_allowed(allowed, actual):
    """Check a signed entitlement against an Apple profile permission value."""
    if isinstance(allowed, bool):
        return isinstance(actual, bool) and (not actual or allowed)
    if isinstance(allowed, str):
        return isinstance(actual, str) and re.fullmatch(re.escape(allowed).replace(r"\*", ".*"), actual) is not None
    if isinstance(allowed, list):
        return isinstance(actual, list) and all(
            any(entitlement_value_allowed(candidate, value) for candidate in allowed) for value in actual
        )
    if isinstance(allowed, dict):
        return isinstance(actual, dict) and all(
            key in allowed and entitlement_value_allowed(allowed[key], value) for key, value in actual.items()
        )
    return type(allowed) is type(actual) and allowed == actual


exit_code = 1
for caught_signal in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
    signal.signal(caught_signal, interrupted)
try:
    lock.acquire()
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    run_directory = root / ".local/native-builds" / f"{stamp}-{target}-{secrets.token_hex(3)}"
    run_directory.mkdir(parents=True, exist_ok=False)
    receipt["status"] = "running"
    receipt["runDirectory"] = str(run_directory)
    receipt["sourceSnapshot"] = snapshot_source(run_directory / "source")
    snapshot = run_directory / "source"
    app = snapshot / "apps/mobile"
    # Only forward environment needed by these unsigned builds. The source
    # snapshot excludes .env files; public backend configuration is explicit.
    forwarded = ("PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TMPDIR",
                 "DEVELOPER_DIR", "JAVA_HOME", "GEM_HOME", "GEM_PATH", "CP_HOME_DIR", "CP_CACHE_DIR",
                 "COCOAPODS_DISABLE_STATS", "ANDROID_HOME", "ANDROID_SDK_ROOT", "ANDROID_USER_HOME",
                 "GRADLE_USER_HOME", "XDG_CACHE_HOME", "EXPO_PUBLIC_API_URL", "DITHAR_CADDY_BINARY") + ads_environment_keys
    build_environment = {key: os.environ[key] for key in forwarded if key in os.environ}
    build_environment.update({"CI": "1", "EXPO_NO_TELEMETRY": "1", "EXPO_NO_DOTENV": "1",
                              "COCOAPODS_DISABLE_STATS": "true",
                              # RN's shared artifact cache ignores XDG/CP roots.
                              # Expo's precompiled pod hook also clears a hardcoded
                              # user-wide CocoaPods cache. Use supported source pods
                              # and direct RN artifact downloads within this snapshot.
                              "RCT_SKIP_CACHES": "1", "EXPO_USE_PRECOMPILED_MODULES": "0",
                              "npm_config_cache": str(root / ".local/npm-cache")})
    save_receipt()
    run_stage("npm-ci", ["npm", "ci", "--no-audit", "--no-fund"], app)
    run_stage("typecheck", ["npm", "run", "typecheck"], app, 180)
    run_stage("lint", ["npm", "run", "lint"], app, 180)
    run_stage("core-tests", ["npm", "run", "test:core"], snapshot, 180)
    run_stage("search-tests", ["npm", "run", "test:search"], snapshot, 180)
    run_stage("app-boundary-tests", ["npm", "run", "test:boundaries"], snapshot, 180)
    run_stage("ads-tests", ["npm", "run", "test:ads"], snapshot, 180)
    run_stage("ads-preflight", ["node", "scripts/ads-preflight.mjs"], snapshot, 60)
    run_stage("ads-native-config", ["node", "scripts/ads-native-config.mjs"], snapshot, 90)
    receipt["advertisingNativeConfiguration"] = json.loads(Path(receipt["stages"][-1]["log"]).read_text())
    save_receipt()
    expo = app / "node_modules/.bin/expo"
    archive_configuration = None
    if target in ("ios-archive-unsigned", "ios-archive-existing"):
        # Resolve app.config.js too; static app.json is not the effective config.
        run_stage("ios-archive-version-config",
                  ["env", "EXPO_OFFLINE=1", str(expo), "config", "--type", "public", "--json"], app, 60)
        archive_configuration = json.loads(Path(receipt["stages"][-1]["log"]).read_text())
    native_platform = "all" if target == "verify" else ("ios" if ios_requested else "android")
    pinned_dependencies = {key: json.loads((app / "package.json").read_text()).get(key, {})
                           for key in ("dependencies", "devDependencies")}
    run_stage("expo-prebuild", [str(expo), "prebuild", "--no-install", "--platform", native_platform,
              "--skip-dependency-update", "react-native,react"], app, 300)
    generated_package = json.loads((app / "package.json").read_text())
    if any(generated_package.get(key, {}) != value for key, value in pinned_dependencies.items()):
        raise BuildFailure("Prebuild changed pinned dependencies; reconcile source/lockfile before compiling.")

    if android_requested:
        run_stage("android-workmanager-generated-rules",
                  ["node", "scripts/verify-android-workmanager.cjs", "--android-root", str(app / "android")],
                  snapshot, 30)
        receipt["androidWorkManagerGeneratedRules"] = json.loads(Path(receipt["stages"][-1]["log"]).read_text())
        save_receipt()

    if ios_requested:
        ios = app / "ios"
        run_stage("pod-install", ["pod", "install"], ios, 1800)
        workspaces = sorted(ios.glob("*.xcworkspace"))
        if len(workspaces) != 1:
            raise BuildFailure("Expected exactly one generated iOS workspace; inspect the snapshot.")
        workspace = workspaces[0]
        run_stage("ios-schemes", ["xcodebuild", "-list", "-json", "-workspace", str(workspace)], ios, 180)
        scheme_log = Path(receipt["stages"][-1]["log"]).read_text()
        try:
            schemes_data = json.loads(scheme_log[scheme_log.index("{"):])
            schemes = schemes_data.get("workspace", {}).get("schemes", [])
        except (ValueError, TypeError):
            raise BuildFailure("Could not parse generated workspace schemes; inspect ios-schemes log.")
        selected_scheme = os.environ.get("DITHAR_IOS_SCHEME")
        if selected_scheme and selected_scheme not in schemes:
            raise BuildFailure("DITHAR_IOS_SCHEME is not in the generated workspace.")
        if not selected_scheme:
            selected_scheme = workspace.stem if workspace.stem in schemes else (schemes[0] if len(schemes) == 1 else None)
        if not selected_scheme:
            raise BuildFailure("Multiple generated schemes; choose the app using DITHAR_IOS_SCHEME.")
        receipt["iosScheme"] = selected_scheme
        signing_arguments = (["DEVELOPMENT_TEAM=" + signing_team, "CODE_SIGN_STYLE=Automatic",
                              "CODE_SIGN_IDENTITY=Apple Development"] if existing_signing else
                             ["CODE_SIGNING_ALLOWED=NO", "CODE_SIGNING_REQUIRED=NO", "CODE_SIGN_IDENTITY="])
        # No -allowProvisioningUpdates: the existing-assets target must not create
        # or update portal profiles, app IDs or certificates. It may fail when the
        # local account/profile state is insufficient; report that actual blocker.
        common = ["xcodebuild", "-quiet", "-workspace", str(workspace), "-scheme", selected_scheme,
                  "-configuration", "Release", "-jobs", "2", "-derivedDataPath", str(run_directory / "DerivedData"),
                  "-resultBundlePath", str(run_directory / "ios-build.xcresult"), *signing_arguments]
        if target in ("ios-archive-unsigned", "ios-archive-existing"):
            archive = run_directory / ("Dithar-development.xcarchive" if existing_signing else "Dithar-unsigned.xcarchive")
            run_stage(target, common + ["-destination", "generic/platform=iOS",
                       "-archivePath", str(archive), "archive"], ios, 3600)
            if not (archive / "Info.plist").is_file():
                raise BuildFailure("xcodebuild exited successfully but no archive metadata was found.")
            archived_app, archived_info, version_metadata = inspect_ios_archive_versions(archive, archive_configuration)
            artifact = {"path": str(archive), "kind": "development-signed-ios-archive" if existing_signing else "unsigned-ios-archive",
                        "distributionReady": False, "requiresDistributionSigning": True,
                        "versionMetadata": version_metadata}
            if existing_signing:
                if (archived_info.get("CFBundleIdentifier") != configuration["ios"]["bundleIdentifier"]
                        or archived_info.get("DTPlatformName") != "iphoneos"):
                    raise BuildFailure("Archived app identifier/platform differs from the intended device build.")
                embedded_js = archived_app / "main.jsbundle"
                if not embedded_js.is_file() or embedded_js.stat().st_size == 0:
                    raise BuildFailure("Device archive lacks its standalone app bundle.")
                if api_https and api_value.encode() not in embedded_js.read_bytes():
                    raise BuildFailure("Configured HTTPS origin is missing from the archived app bundle.")
                run_stage("ios-archive-signature-verify",
                          ["codesign", "--verify", "--deep", "--strict", str(archived_app)], ios, 120)
                # Capture public signature/profile metadata in memory; do not print
                # certificate bodies, profile UUIDs, account details or device IDs.
                signature = subprocess.run(["codesign", "--display", "--verbose=4", str(archived_app)],
                                           env=build_environment, capture_output=True, text=True, timeout=30)
                signature_text = signature.stdout + "\n" + signature.stderr
                signed_team = re.search(r"(?m)^TeamIdentifier=([A-Z0-9]{10})\s*$", signature_text)
                if signature.returncode or not signed_team or signed_team.group(1) != signing_team:
                    raise BuildFailure("Device archive signature does not match the verified Apple team.")
                profile_path = archived_app / "embedded.mobileprovision"
                if not profile_path.is_file():
                    raise BuildFailure("Development archive lacks its embedded provisioning profile.")
                profile_result = subprocess.run(["security", "cms", "-D", "-i", str(profile_path)],
                                                env=build_environment, capture_output=True, timeout=30)
                try:
                    profile = plistlib.loads(profile_result.stdout) if profile_result.returncode == 0 else {}
                except (ValueError, TypeError, plistlib.InvalidFileException):
                    raise BuildFailure("Could not parse the archive's embedded provisioning profile.")
                expiry = profile.get("ExpirationDate")
                if isinstance(expiry, datetime.datetime) and expiry.tzinfo is None:
                    expiry = expiry.replace(tzinfo=datetime.timezone.utc)
                profile_identifier = profile.get("Entitlements", {}).get("application-identifier", "")
                identifier_pattern = re.escape(profile_identifier).replace(r"\*", ".*")
                profile_matches_app = any(
                    re.fullmatch(identifier_pattern, prefix + "." + archived_info["CFBundleIdentifier"])
                    for prefix in profile.get("ApplicationIdentifierPrefix", []) if isinstance(prefix, str)
                )
                if (signing_team not in profile.get("TeamIdentifier", [])
                        or profile.get("Entitlements", {}).get("get-task-allow") is not True
                        or not profile_matches_app
                        or not isinstance(expiry, datetime.datetime)
                        or expiry <= datetime.datetime.now(datetime.timezone.utc)):
                    raise BuildFailure("Embedded profile is not an unexpired development profile authorizing this app/team.")
                public_certificate_prefix = run_directory / "archive-public-certificate-"
                extracted = subprocess.run(["codesign", "--display", "--extract-certificates",
                                            str(public_certificate_prefix), str(archived_app)],
                                           env=build_environment, capture_output=True, timeout=30)
                leaf_path = Path(str(public_certificate_prefix) + "0")
                if extracted.returncode or not leaf_path.is_file():
                    raise BuildFailure("Could not inspect the archive's public signing certificate.")
                leaf_digest = hashlib.sha256(leaf_path.read_bytes()).hexdigest()
                authorized_certificates = {
                    hashlib.sha256(value).hexdigest()
                    for value in profile.get("DeveloperCertificates", []) if isinstance(value, bytes)
                }
                if leaf_digest not in authorized_certificates:
                    raise BuildFailure("Archive signing certificate is not authorized by the embedded profile.")
                entitlements_result = subprocess.run(["codesign", "--display", "--entitlements", "-", "--xml",
                                                      str(archived_app)], env=build_environment,
                                                     capture_output=True, timeout=30)
                try:
                    signed_entitlements = plistlib.loads(entitlements_result.stdout) if entitlements_result.returncode == 0 else {}
                except (ValueError, TypeError, plistlib.InvalidFileException):
                    raise BuildFailure("Could not inspect the archive's signed entitlements.")
                signed_identifier = signed_entitlements.get("application-identifier", "")
                signed_debug = signed_entitlements.get("get-task-allow")
                expected_identifiers = {
                    prefix + "." + archived_info["CFBundleIdentifier"]
                    for prefix in profile.get("ApplicationIdentifierPrefix", []) if isinstance(prefix, str)
                }
                if (signed_identifier not in expected_identifiers
                        or not re.fullmatch(identifier_pattern, signed_identifier)
                        or signed_entitlements.get("com.apple.developer.team-identifier") != signing_team
                        or not isinstance(signed_debug, bool)
                        or not entitlement_value_allowed(profile.get("Entitlements", {}), signed_entitlements)):
                    raise BuildFailure("Archive's signed application/team/debug entitlements disagree with its development profile.")
                artifact.update({"bundleIdentifier": archived_info["CFBundleIdentifier"], "platform": "iphoneos",
                                 "teamIdentifier": signing_team, "signatureVerified": True,
                                 "profileKind": "development", "profileExpiresAt": expiry.isoformat(),
                                 "signingCertificateMatchesProfile": True,
                                 "signingCertificateSha256": leaf_digest,
                                 "signedIdentityEntitlementsMatchProfile": True,
                                 "signedEntitlementsAuthorizedByProfile": True,
                                 "signedGetTaskAllow": signed_debug,
                                 "bundledJavaScript": True,
                                 "bundleSha256": hashlib.sha256(embedded_js.read_bytes()).hexdigest(),
                                 "configuredHttpsOriginEmbedded": api_https})
            receipt["artifacts"].append(artifact)
        else:
            run_stage("ios-simulator", common + ["-sdk", "iphonesimulator", "-destination",
                       "generic/platform=iOS Simulator", "ARCHS=arm64", "ONLY_ACTIVE_ARCH=YES", "build"], ios, 3600)
            apps = list((run_directory / "DerivedData/Build/Products/Release-iphonesimulator").glob("*.app"))
            matching = []
            for bundle in apps:
                with (bundle / "Info.plist").open("rb") as handle:
                    info = plistlib.load(handle)
                if info.get("CFBundleIdentifier") == configuration["ios"]["bundleIdentifier"]:
                    matching.append(bundle)
            if len(matching) != 1:
                raise BuildFailure("Expected one simulator app with the configured bundle identifier.")
            bundled_js = matching[0] / "main.jsbundle"
            if not bundled_js.is_file() or bundled_js.stat().st_size == 0:
                raise BuildFailure("Simulator preview is missing its standalone JavaScript/Hermes bundle.")
            receipt["artifacts"].append({"path": str(matching[0]), "kind": "ios-simulator-app",
                                         "bundledJavaScript": True, "distributionReady": False})

    if android_requested:
        android = app / "android"
        wrapper = android / "gradlew"
        if not wrapper.is_file():
            raise BuildFailure("Expo prebuild did not generate the Android Gradle wrapper.")
        preview = target != "android-debug"
        expected_signer = None
        if preview:
            generated_gradle = (android / "app/build.gradle").read_text()
            release_block = re.search(r"\brelease\s*\{([\s\S]*?)signingConfig\s+signingConfigs\.debug\b", generated_gradle)
            if not release_block:
                raise BuildFailure("Generated release configuration is not the reviewed Expo debug-signing default.")
            # This is Expo's public development key, not a publisher/upload key.
            with tarfile.open(app / "node_modules/expo/template.tgz", "r:gz") as template:
                template_key = template.extractfile("package/android/app/debug.keystore")
                if template_key is None or template_key.read() != (android / "app/debug.keystore").read_bytes():
                    raise BuildFailure("Generated key differs from Expo's public debug key; refusing preview signing.")
            certificate = subprocess.run(["keytool", "-exportcert", "-keystore", str(android / "app/debug.keystore"),
                                          "-storepass", "android", "-alias", "androiddebugkey"],
                                         env=build_environment, capture_output=True, timeout=30)
            if certificate.returncode != 0:
                raise BuildFailure("Could not read the public Expo debug certificate for preview verification.")
            expected_signer = hashlib.sha256(certificate.stdout).hexdigest()
        variant = "release" if preview else "debug"
        task = ":app:assembleRelease" if preview else ":app:assembleDebug"
        run_stage("android-preview" if preview else "android-debug",
                  [str(wrapper), "--no-daemon", "--max-workers=2", task], android, 3600)
        apks = sorted((android / f"app/build/outputs/apk/{variant}").glob("*.apk"))
        if not apks:
            raise BuildFailure("Gradle exited successfully but no APK was produced.")
        for apk in apks:
            constructor_audit = run_directory / (apk.name + ".workmanager-constructor.json")
            expected_apk_sha = hashlib.sha256(apk.read_bytes()).hexdigest()
            run_stage("android-workmanager-constructor",
                      [sys.executable, "scripts/audit-android-workmanager.py", "--apk", str(apk),
                       "--expected-sha256", expected_apk_sha, "--output", str(constructor_audit)], snapshot, 60)
            constructor_result = json.loads(constructor_audit.read_text())
            if constructor_result.get("passed") is not True or constructor_result.get("apkSha256") != expected_apk_sha:
                raise BuildFailure("Actual APK WorkManager constructor audit did not pass for this artifact.")
            aapt2 = Path(build_environment["ANDROID_SDK_ROOT"]) / "build-tools/37.0.0/aapt2"
            run_stage("android-merged-manifest", [str(aapt2), "dump", "badging", str(apk)], android, 60)
            manifest_log = Path(receipt["stages"][-1]["log"])
            manifest_output = manifest_log.read_text()
            run_stage("android-ads-permissions", ["node", "scripts/ads-native-config.mjs",
                      "--compiled-android-badging", str(manifest_log)], snapshot, 60)
            advertising_permissions = json.loads(Path(receipt["stages"][-1]["log"]).read_text())
            declared_permissions = set(re.findall(
                r"(?m)^uses-permission(?:-sdk-\d+)?:\s+name='([^']+)'", manifest_output,
            ))
            blocked_permissions = {
                value if "." in value else "android.permission." + value
                for value in configuration["android"].get("blockedPermissions", [])
            }
            # Include the reviewed dynamic policy, not only static app.json.
            blocked_permissions.update(advertising_permissions["blockedPermissionsChecked"])
            forbidden = sorted(declared_permissions & blocked_permissions)
            if forbidden:
                raise BuildFailure("Blocked permissions remain in the merged APK: " + ", ".join(forbidden))
            if "android.permission.INTERNET" not in declared_permissions:
                raise BuildFailure("Merged APK lacks the INTERNET permission required for search.")
            package_match = re.search(r"(?m)^package:\s+name='([^']+)'", manifest_output)
            if not package_match or package_match.group(1) != configuration["android"]["package"]:
                raise BuildFailure("Merged APK application identifier differs from app configuration.")
            if preview:
                with zipfile.ZipFile(apk) as bundle:
                    if "assets/index.android.bundle" not in bundle.namelist() or bundle.getinfo("assets/index.android.bundle").file_size == 0:
                        raise BuildFailure("Standalone preview APK does not contain the expected JavaScript/Hermes bundle.")
                apksigner = Path(build_environment["ANDROID_SDK_ROOT"]) / "build-tools/37.0.0/apksigner"
                run_stage("android-preview-signature", [str(apksigner), "verify", "--print-certs", str(apk)], android, 60)
                signer_output = Path(receipt["stages"][-1]["log"]).read_text()
                fingerprints = re.findall(
                    r"(?m)^(?:Signer #\d+|V[234] Signer):?\s+certificate SHA-256 digest:\s*([0-9a-fA-F]{64})\s*$",
                    signer_output,
                )
                if not fingerprints or {value.lower() for value in fingerprints} != {expected_signer}:
                    raise BuildFailure("Preview APK signer does not match the public Expo debug certificate.")
                record_file(apk, "android-standalone-preview-apk-debug-signed")
                receipt["artifacts"][-1]["bundledJavaScript"] = True
                receipt["artifacts"][-1]["signer"] = "public-expo-template-debug-certificate"
            else:
                record_file(apk, "android-debug-apk-requires-metro")
            if receipt["artifacts"][-1]["sha256"] != expected_apk_sha:
                raise BuildFailure("APK changed after its WorkManager constructor audit.")
            receipt["artifacts"][-1]["workManagerConstructorAudit"] = {
                "path": str(constructor_audit),
                "sha256": hashlib.sha256(constructor_audit.read_bytes()).hexdigest(),
                "passed": True,
            }
            receipt["artifacts"][-1]["applicationId"] = package_match.group(1)
            receipt["artifacts"][-1]["manifestPermissions"] = sorted(declared_permissions)
            receipt["artifacts"][-1]["blockedPermissionsChecked"] = sorted(blocked_permissions)
            receipt["artifacts"][-1]["blockedPermissionsAbsent"] = True
            receipt["artifacts"][-1]["advertisingPermissions"] = advertising_permissions

    receipt["status"] = "passed"
    exit_code = 0
except BuildInterrupted as error:
    receipt["status"] = "interrupted"
    receipt["error"] = str(error)
    print(str(error), file=sys.stderr)
    exit_code = 130
except Exception as error:
    receipt["status"] = "failed"
    receipt["error"] = str(error)
    print(str(error), file=sys.stderr)
    exit_code = 75 if run_directory is None else 1
finally:
    # Repeated Ctrl-C must not release the slot while this run's subprocess is
    # still compiling. Terminate only our process group, then release our token.
    for caught_signal in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(caught_signal, signal.SIG_IGN)
    if active_process is not None and not stop_owned_process():
        receipt["status"] = "failed"
        receipt["error"] = "Process group ownership was lost; shared native lock retained for inspection."
        save_receipt()
        raise BuildFailure(receipt["error"])
    receipt["finishedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    save_receipt()
    lock.release()
    if run_directory is not None:
        print(f"Build status: {receipt['status']}. Receipt: {run_directory / 'build.json'}", flush=True)
sys.exit(exit_code)
PY
