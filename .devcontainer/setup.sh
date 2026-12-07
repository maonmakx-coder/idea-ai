#!/usr/bin/env bash
# Runs once when the codespace is created: ffmpeg and caption fonts, dependencies, production build.
set -euo pipefail
sudo apt-get update
sudo apt-get install -y --no-install-recommends ffmpeg fonts-noto-core
npm ci
npm run build
