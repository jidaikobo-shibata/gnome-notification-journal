#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
glib-compile-schemas --strict schemas
gjs -m tests/model.test.js
gjs -m tests/storage.test.js
for file in extension.js prefs.js lib/*.js tests/*.js scripts/*.js; do
    node --check "$file"
done
bash -n scripts/test-headless.sh
git diff --check
