#!/bin/sh
set -eu
cd "$(dirname "$0")"
npm ci --ignore-scripts
case "$(uname -sm)" in
  'Darwin arm64')
    asset=go2rtc_darwin_arm64.tar.gz
    hash=9f05e7997efe15305b4287894925d0c422a3b98b685f741be711f265d509dbaf ;;
  'Linux x86_64')
    asset=go2rtc_linux_amd64
    hash=1929e3f41bbb9dae76e0180a25271f019c66e291aef316e225fd044fbb51686c ;;
  *) echo 'Use Apple silicon or 64-bit Intel/AMD Linux.' >&2; exit 1 ;;
esac
mkdir -p .bin
cd .bin
curl -fsSL "https://github.com/AlexxIT/go2rtc/releases/download/v1.11.0/$asset" -o download
echo "$hash  download" | shasum -a 256 -c -
case "$asset" in
  *.gz) tar -xzf download go2rtc_darwin_arm64; mv go2rtc_darwin_arm64 go2rtc ;;
  *) mv download go2rtc ;;
esac
chmod 700 go2rtc
