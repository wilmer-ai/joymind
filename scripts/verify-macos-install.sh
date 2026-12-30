#!/bin/bash
# Check an installation against a trusted, independently recorded DMG hash.
# No signing credentials, Node.js, installer changes or quarantine exceptions.
set -euo pipefail
fail() { printf '%s\n' "$*" >&2; exit 1; }
[[ $(uname -s) == Darwin ]] || fail 'Requires macOS'
[[ $# -ge 2 && $# -le 3 ]] || fail 'Usage: bash scripts/verify-macos-install.sh <dmg> <sha256> [installed-app]'
image=$1
expected=$2
installed=${3:-/Applications/Joymind.app}
[[ "$expected" =~ ^[a-f0-9]{64}$ && -f "$image" ]] || fail 'Provide the DMG and its expected lowercase SHA-256'
actual=$(shasum -a 256 < "$image" | cut -d ' ' -f 1)
[[ "$actual" == "$expected" ]] || fail 'DMG SHA-256 mismatch'
[[ -d "$installed" && ! -L "$installed" ]] || fail 'Install Joymind.app before checking it'
hdiutil verify "$image" >/dev/null
codesign --verify --strict "$image"
spctl --assess --type open --context context:primary-signature "$image"
stage=$(mktemp -d "${TMPDIR:-/tmp}/joymind-inspect.XXXXXXXX")
mounted=0
cleanup() {
  if [[ "$mounted" == 1 ]]; then hdiutil detach "$stage" >/dev/null || return 1; fi
  if [[ -d "$stage" ]]; then rmdir "$stage"; fi
}
trap cleanup EXIT
hdiutil attach -readonly -nobrowse -mountpoint "$stage" "$image" >/dev/null
mounted=1
bundle="$stage/Joymind.app"
[[ -d "$bundle" && ! -L "$bundle" ]] || fail 'Application missing from DMG'
# Compare the signed CodeDirectory of the complete app, not just its version string.
app_hash() {
  local info
  codesign --verify --deep --strict "$1" || return 1
  info=$(codesign -dv --verbose=4 "$1" 2>&1) || return 1
  grep -Fqx 'Identifier=dev.joymind.desktop' <<<"$info" || return 1
  grep -q '^Authority=Developer ID Application:' <<<"$info" || return 1
  sed -n 's/^CDHash=//p' <<<"$info"
}
reference=$(app_hash "$bundle") || fail 'Unexpected image signature'
current=$(app_hash "$installed") || fail 'Unexpected installed signature'
[[ -n "$reference" && "$reference" == "$current" ]] || fail 'Installed application differs from this DMG'
spctl --assess --type execute "$installed"
if command -v syspolicy_check >/dev/null; then syspolicy_check distribution "$installed"; fi
echo "Installed Joymind matches verified DMG $actual and passed macOS assessments"
