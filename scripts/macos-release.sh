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
  elif [[ "$api_key" = /* && -s "$api_key" && -n "$api_id" && -n "$issuer" ]]; then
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
build=(pnpm --filter @joymind/desktop exec electron-builder --mac dmg "--$arch" --publish never "-c.directories.output=$output" -c.mac.notarize=false -c.dmg.writeUpdateInfo=false)
if [[ "$mode" == signed ]]; then
  (
    if [[ -n "$p12" ]]; then
      export CSC_LINK="$p12"
      CSC_KEY_PASSWORD=$(cat "$passfile")
      export CSC_KEY_PASSWORD
    fi
    "${build[@]}" -c.forceCodeSigning=true "-c.mac.identity=($team)" -c.mac.hardenedRuntime=true -c.dmg.sign=true
  )
else
  CSC_IDENTITY_AUTO_DISCOVERY=false "${build[@]}"
fi
images=("$output"/*.dmg)
[[ ${#images[@]} == 1 && -f "${images[0]}" ]] || abort_release 'Expected one fresh disk image'
image=${images[0]}
hdiutil verify "$image"
stage=$(mktemp -d "${TMPDIR:-/tmp}/joymind-mac.XXXXXXXX")
mount="$stage/mounted"
mkdir "$mount"
mounted=0
cleanup_release() {
  if [[ $mounted == 1 ]]; then hdiutil detach "$mount" || return 1; fi
  rm -rf -- "$stage"
}
trap cleanup_release EXIT
check_signature(){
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
copy_candidate(){
  hdiutil attach -nobrowse -readonly -mountpoint "$mount" "$image"
  mounted=1
  [[ -d "$mount/Joymind.app" && ! -L "$mount/Joymind.app" ]] || abort_release 'Application not found in image'
  ditto "$mount/Joymind.app" "$1"
  hdiutil detach "$mount"
  mounted=0
}
app="$stage/Joymind.app"
copy_candidate "$app"
if [[ "$mode" == signed ]]; then
  check_signature "$image"
  check_signature "$app"
fi
JOYMIND_EXECUTABLE="$app/Contents/MacOS/Joymind" pnpm test:packaged 2>&1 | tee "$output/acceptance.log"
[[ $(grep -c '^{"test":' "$output/acceptance.log") -ge 26 ]] || abort_release 'Missing packaged launch evidence'
if [[ "$mode" == signed ]]; then
  xcrun notarytool submit "$image" "${auth[@]}" --wait --timeout 45m --output-format json > "$output/notarization.json"
  [[ $(plutil -extract status raw -o - "$output/notarization.json") == Accepted ]] || abort_release 'Apple did not accept this submission'
  xcrun stapler staple "$image"
  xcrun stapler validate "$image"
  hdiutil verify "$image"
  check_signature "$image"
  spctl --assess --type open --context context:primary-signature --verbose=4 "$image"
  copy_candidate "$stage/verified/Joymind.app"
  check_signature "$stage/verified/Joymind.app"
  spctl --assess --type execute --verbose=4 "$stage/verified/Joymind.app"
  echo 'Developer ID, Apple notarization, stapled ticket and Gatekeeper checks passed'
else
  echo 'Local DMG verified. No Developer ID or notarization assertion.'
fi
(cd "$output" && shasum -a 256 ./*.dmg | tee SHA256SUMS)
