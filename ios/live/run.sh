#!/usr/bin/env bash
# Runs the real app on an iPad simulator against two servers on this machine: a stand-in for the old
# one, and for the new one a stand-in or, with `--real`, the server of cloud/. See live/README.md.
#
#   SIMULATOR=<id> ios/live/run.sh           # two stand-ins
#   SIMULATOR=<id> ios/live/run.sh --real    # the real new server
#
# SIMULATOR is the ID of a simulator that is already booted, an iPad if there is one. This script never
# creates, boots, erases or clones any: that is what makes a Mac busy. In that simulator it puts OpenCozy
# in again and adds a certificate authority whose key is gone before the run starts.
# PICTURES=<folder> keeps a picture of every step.
set -euo pipefail
cd "$(dirname "$0")/.."
derived=build/DerivedData
work=$(mktemp -d)
servers=
simulator=${SIMULATOR:?Set it to the ID of a booted simulator: xcrun simctl list devices booted}
xcrun simctl list devices booted | grep -q "$simulator" || { echo "Simulator $simulator isn't booted." >&2; exit 1; }

finish() {
  [[ -z "$servers" ]] || kill "$servers" 2> /dev/null || true
  rm -rf "$work"
}
trap finish EXIT

# A certificate for localhost, signed by a throwaway authority whose key is deleted at once.
ec=(-newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes)
{
  openssl req -x509 "${ec[@]}" -keyout "$work/authority-key.pem" -out "$work/authority.pem" -days 2 \
    -subj '/CN=OpenCozy live run' -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign'
  openssl req "${ec[@]}" -keyout "$work/key.pem" -out "$work/request.pem" -subj '/CN=localhost'
  printf 'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n' > "$work/extensions"
  openssl x509 -req -in "$work/request.pem" -CA "$work/authority.pem" -CAkey "$work/authority-key.pem" -CAcreateserial \
    -days 2 -extfile "$work/extensions" -out "$work/cert.pem"
} 2> "$work/openssl.log" || { cat "$work/openssl.log" >&2; exit 1; }
rm "$work/authority-key.pem"

node live/servers.mjs "$work" "$@" &
servers=$!
for _ in $(seq 300); do [[ -s "$work/control" ]] && break; sleep 0.1; done
control=$(cat "$work/control") || { echo "The servers didn't start." >&2; exit 1; }

xcodegen generate > /dev/null
xcrun simctl keychain "$simulator" add-root-cert "$work/authority.pem"

pictures=${PICTURES:-$work/pictures}
mkdir -p "$pictures"
bundle=$(xcodebuild -project OpenCozy.xcodeproj -target OpenCozy -showBuildSettings 2> /dev/null | awk '$1 == "PRODUCT_BUNDLE_IDENTIFIER" { print $3 }' || true)
[[ -z "$bundle" ]] || xcrun simctl uninstall "$simulator" "$bundle" || true
rm -rf build/Live.xcresult
TEST_RUNNER_OPENCOZY_LIVE="$control" TEST_RUNNER_OPENCOZY_PICTURES="$pictures" \
  xcodebuild -project OpenCozy.xcodeproj -scheme Live -destination "platform=iOS Simulator,id=$simulator" \
  -derivedDataPath "$derived" -resultBundlePath build/Live.xcresult \
  -parallel-testing-enabled NO -disable-concurrent-destination-testing -jobs 4 \
  CODE_SIGN_IDENTITY=- CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= test
