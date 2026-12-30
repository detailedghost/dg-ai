<!-- Infrastructure learnings. Max 100 lines. Prune oldest when full. -->
<!-- Format: - [YYYY-MM-DD] one learning per line, concise and actionable -->
<!-- Any agent may add entries. Prune the oldest lines when the file passes 100 lines. -->
- [2026-12-30] A hosted job that no runner takes ends `cancelled` with runner_id 0 and a "not acquired by Runner" annotation; a person cancel of a queued job may look the same without the annotation. `scripts/release-retry.ts` relies on this.
