#!/bin/bash
# Build and exercise a fresh, isolated DMG. Only "signed" can submit to Apple.
set -euo pipefail
set +x
cd "$(dirname "$0")/.."
abort_release() { printf '%s\n' "$*" >&2; exit 1; }
mode=${1:-check}
case "$mode" in check|verify|signed) ;; *) abort_release 'Use check, verify or signed' ;; esac
[[ $(uname -s) == Darwin ]] || abort_release 'Requires macOS and Xcode'
for tool in notarytool stapler codesign spctl; do xcrun --find "$tool" >/dev/null; done
arch=$(uname -m)
[[ "$arch" != x86_64 ]] || arch=x64
[[ "$arch" == arm64 || "$arch" == x64 ]] || abort_release 'Unsupported build host'
team=${JOYMIND_MAC_TEAM_ID:-}
p12=${JOYMIND_MAC_P12_FILE:-}
passfile=${JOYMIND_MAC_PASSWORD_FILE:-}
profile=${JOYMIND_NOTARY_PROFILE:-}
api_key=${APPLE_API_KEY:-}
api_id=${APPLE_API_KEY_ID:-}
issuer=${APPLE_API_ISSUER:-}
# Do not forward credentials to the build, test application or package lifecycle hooks.
unset CSC_LINK CSC_KEY_PASSWORD CSC_NAME CSC_IDENTITY_AUTO_DISCOVERY APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER
unset JOYMIND_MAC_TEAM_ID
unset APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID JOYMIND_NOTARY_PROFILE JOYMIND_MAC_P12_FILE JOYMIND_MAC_PASSWORD_FILE
if [[ "$mode" != verify ]]; then
  identities=$(security find-identity -v -p codesigning)
  count=$(printf '%s\n' "$identities" | awk '/"Developer ID Application:/ {n++} END{print n+0}')
  echo "Developer ID Application identities in keychain: $count"
  [[ "$team" =~ ^[A-Z0-9]{10}$ ]] || abort_release 'Set JOYMIND_MAC_TEAM_ID for the intended Developer ID team'
  if [[ -n "$p12" || -n "$passfile" ]]; then
    [[ "$p12" = /* && "$passfile" = /* && -s "$p12" && -s "$passfile" && -r "$p12" && -r "$passfile" ]] || abort_release 'Expected absolute paths to certificate and password files'
    openssl pkcs12 -in "$p12" -passin "file:$passfile" -clcerts -nokeys 2>/dev/null |
      openssl x509 -noout -subject -nameopt RFC2253 -checkend 0 |
      grep -E "CN=Developer ID Application: .*\\($team\\)" >/dev/null || abort_release 'Check Developer ID certificate, password, expiration and team'
  else
    printf '%s\n' "$identities" | grep -F 'Developer ID Application:' | grep -F "($team)" >/dev/null || abort_release 'No valid Developer ID Application identity for this team'
  fi
  if [[ -n "$profile" ]]; then
    auth=(--keychain-profile "$profile")
  elif [[ "$api_key" = /* && -r "$api_key" && -s "$api_key" && -n "$api_id" && "$issuer" =~ ^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$ ]]; then
    auth=(--key "$api_key" --key-id "$api_id" --issuer "$issuer")
  else
    abort_release 'Set JOYMIND_NOTARY_PROFILE or the Apple team API key path, key ID and issuer'
  fi
  echo 'Local configuration present. Apple authorization and signature are checked during signed distribution.'
  [[ "$mode" == signed ]] || exit 0
  xcrun notarytool history "${auth[@]}" --output-format json >/dev/null || abort_release 'Apple notary authorization failed'
fi
release="$PWD/packages/desktop/release"
mkdir -p "$release"
output=$(mktemp -d "$release/mac-$mode-$arch.XXXXXXXX")
echo "Output: $output"
pnpm build
pnpm release:check
pnpm --filter @joymind/desktop dist:cli
pnpm --filter @joymind/desktop exec tsx scripts/release.ts desktop
build=(pnpm --filter @joymind/desktop exec electron-builder "--$arch" --publish never "-c.directories.output=$output" -c.mac.notarize=false -c.dmg.writeUpdateInfo=false)
stage=$(mktemp -d "${TMPDIR:-/tmp}/joymind-mac.XXXXXXXX")
mount="$stage/mounted"
mkdir "$mount"
mounted=0
cleanup_release() {
  if [[ $mounted == 1 ]]; then hdiutil detach "$mount" || return 1; fi
  rm -rf -- "$stage"
}
trap cleanup_release EXIT

# Limit certificate access to the builder. Its temporary keychain is private to this run.
sign_package() (
  export APP_BUILDER_TMP_DIR="$stage"
  if [[ -n "$p12" ]]; then
    export CSC_LINK="$p12"
    CSC_KEY_PASSWORD=$(cat "$passfile")
    export CSC_KEY_PASSWORD
  fi
  "${build[@]}" -c.forceCodeSigning=true "-c.mac.identity=($team)" -c.mac.hardenedRuntime=true -c.dmg.sign=true "$@"
)
check_signature() {
  local info
  codesign --verify --strict --verbose=2 "$1"
  info=$(codesign -dv --verbose=4 "$1" 2>&1)
  grep -Fqx "TeamIdentifier=$team" <<<"$info" || abort_release 'Unexpected signing team'
  grep -q '^Authority=Developer ID Application:' <<<"$info" || abort_release 'Not a Developer ID Application certificate'
  grep -q '^Timestamp=' <<<"$info" || abort_release 'Missing secure timestamp'
  if [[ "$1" == *.app ]]; then
    grep -Eq 'flags=.*runtime' <<<"$info" || abort_release 'Missing hardened runtime'
    grep -Fqx 'Identifier=dev.joymind.desktop' <<<"$info" || abort_release 'Unexpected bundle ID'
    codesign --verify --strict --deep --verbose=2 "$1"
  fi
}
test_app() {
  JOYMIND_EXECUTABLE="$1/Contents/MacOS/Joymind" pnpm test:packaged 2>&1 | tee "$output/$2.log"
  [[ $(grep -c '^{"test":' "$output/$2.log") -ge 26 ]] || abort_release 'Missing packaged launch evidence'
}
notarize() {
  local file="$1" label="$2" ticket="$3" submission digest
  digest=$(shasum -a 256 "$file" | cut -d ' ' -f 1)
  # Keep the submission ID even if the network fails while waiting for Apple.
  xcrun notarytool submit "$file" "${auth[@]}" --no-wait --output-format json > "$output/$label-submission.json"
  submission=$(plutil -extract id raw -o - "$output/$label-submission.json")
  [[ "$submission" =~ ^[a-fA-F0-9-]{36}$ ]] || abort_release 'Missing notarization submission ID'
  echo "Waiting for Apple to process $label"
  xcrun notarytool wait "$submission" "${auth[@]}" --timeout 45m --output-format json > "$output/$label.json"
  [[ $(plutil -extract status raw -o - "$output/$label.json") == Accepted ]] || abort_release "Apple did not accept $label"
  xcrun notarytool log "$submission" "${auth[@]}" > "$output/$label-log.json"
  pnpm --filter @joymind/desktop exec tsx scripts/verify-notary.ts "$output/$label-log.json" "$submission" "$digest"
  xcrun stapler staple "$ticket"
  xcrun stapler validate "$ticket"
  check_signature "$ticket"
}
if [[ "$mode" == signed ]]; then
  sign_package --mac dir
  app="$output/mac-$arch/Joymind.app"
  if [[ "$arch" == x64 ]]; then app="$output/mac/Joymind.app"; fi
  check_signature "$app"
  test_app "$app" signed-app
  ditto -c -k --keepParent "$app" "$stage/Joymind.zip"
  notarize "$stage/Joymind.zip" app-notarization "$app"
  spctl --assess --type execute --verbose=4 "$app"
  sign_package --mac dmg --prepackaged "$app"
else
  CSC_IDENTITY_AUTO_DISCOVERY=false "${build[@]}" --mac dmg
fi
images=("$output"/*.dmg)
[[ ${#images[@]} == 1 && -f "${images[0]}" ]] || abort_release 'Expected one fresh disk image'
image=${images[0]}
hdiutil verify "$image"
if [[ "$mode" == signed ]]; then
  check_signature "$image"
  notarize "$image" notarization "$image"
  hdiutil verify "$image"
  spctl --assess --type open --context context:primary-signature --verbose=4 "$image"
fi
# Exercise a fresh copy from the actual distribution image, after both tickets are attached.
hdiutil attach -nobrowse -readonly -mountpoint "$mount" "$image"
mounted=1
[[ -d "$mount/Joymind.app" && ! -L "$mount/Joymind.app" ]] || abort_release 'Application not found in image'
installed="$stage/Applications/Joymind.app"
mkdir "$stage/Applications"
ditto "$mount/Joymind.app" "$installed"
hdiutil detach "$mount"
mounted=0
if [[ "$mode" == signed ]]; then
  check_signature "$installed"
  xcrun stapler validate "$installed"
  spctl --assess --type execute --verbose=4 "$installed"
  if command -v syspolicy_check >/dev/null; then syspolicy_check distribution "$installed"; fi
  cmp "$app/Contents/Resources/app.asar" "$installed/Contents/Resources/app.asar"
fi
test_app "$installed" acceptance
if [[ "$mode" == signed ]]; then
  check_signature "$installed"
  echo 'Developer ID, both Apple notarizations, stapled tickets and Gatekeeper checks passed'
else
  echo 'Local DMG verified. No Developer ID or notarization assertion.'
fi
(cd "$output" && shasum -a 256 ./*.dmg | tee SHA256SUMS && shasum -a 256 -c SHA256SUMS)
