Adds three static security checks with no changes to plugin behavior:

- `tools/plugin-layout.mjs` now rejects invisible, zero-width, line-separator, and bidi Unicode characters across text files under `plugins/pstack/` (skipping binaries and symlinks), reporting the file, line, codepoint, and reason. Only the exact emoji ZWJ test vector in `plugins/pstack/skills/statechart/scripts/test/labels.ts` is allowlisted.
- `.github/scripts/skill-evaluator-report.mjs` now bounds `sourceLine()` so `file_path` (including symlinks) must stay strictly inside the scanned plugin tree before reading from disk, returning `null` otherwise.
- `tests/directory-scan.test.mjs` now checks all shipped `plugins/pstack/**/*.{js,mjs,ts}` files against `WHOLE_ENVIRONMENT`, documenting the 16 existing files outside `VERIFIED` that intentionally inherit or default to `process.env` so new scripts cannot silently add whole-environment reads.
