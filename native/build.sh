#!/bin/sh
set -eu

if [ "$(uname -s)" != "Darwin" ]; then
  echo "native/build.sh must be run on macOS 13 or newer. AppKit and ScreenCaptureKit are unavailable on $(uname -s)." >&2
  exit 1
fi

if ! command -v swiftc >/dev/null 2>&1; then
  echo "swiftc was not found. Install Xcode Command Line Tools or Xcode before building." >&2
  exit 1
fi

SDKROOT="$(xcrun --sdk macosx --show-sdk-path)"
SDK_VERSION="$(xcrun --sdk macosx --show-sdk-version)"
SDK_MAJOR="${SDK_VERSION%%.*}"
case "$SDK_MAJOR" in
  ""|*[!0-9]*) echo "Could not parse the macOS SDK version: $SDK_VERSION" >&2; exit 1 ;;
esac
if [ "$SDK_MAJOR" -lt 13 ]; then
  echo "The macOS SDK is $SDK_VERSION. Build with a macOS 13+ SDK." >&2
  exit 1
fi

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
OUTPUT="${1:-$SCRIPT_DIR/magpie-livesub-helper}"
ARCH="${ARCH:-arm64}"

exec swiftc "$SCRIPT_DIR/magpie-livesub-helper.swift" \
  -sdk "$SDKROOT" \
  -target "${ARCH}-apple-macos13.0" \
  -framework AppKit \
  -framework AVFoundation \
  -framework CoreMedia \
  -framework ScreenCaptureKit \
  -o "$OUTPUT"
