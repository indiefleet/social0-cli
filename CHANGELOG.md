# Changelog

All notable changes to `social0` will be documented in this file.

## [Unreleased]

### Fixed

- `publish <id> --schedule` and `publish file.md --schedule` schedule the post; they used to publish it at once. `--platform` and `--media` override a markdown file's front matter, and are refused for a saved post instead of being ignored. `post create` refuses `--publish` together with `--schedule`
- Publishing reports failed and partly published posts as such, with the reason. A fully failed publish exits with code 1
- When a status check fails after a post was accepted, the error gives the tracking ID and says not to publish again
- `schedule <file.json>` and `import` read every item before sending any, and say how many went through if the API refuses one
- A platform name shared by several active accounts is refused with the account IDs, instead of picking the first account
- `in 2 hours` and times with a timezone (`9am EST`, `...Z`) are exact instants, whatever the timezone of the machine
- A long `Retry-After` is reported instead of waited out in silence, and status polling slows down to every 10 seconds
- `login` checks a new key before replacing the stored one
- `--json` prints only JSON when creating or scheduling posts, and `[]` when there are no accounts
- `analytics` and `inbox` use `--since` / `--until` without `--range custom`
- `export` writes every page of posts, not only the first 100
- Large uploads get a timeout that fits their size
- API validation errors show the rejected fields; errors in `export`, `import`, `link`, `watch` and `logs` no longer print a stack trace or get swallowed
- Credential storage works with the module shape Node gives `keytar`
- `drafts publish 1`, `drafts delete 1` and `publish 1` acted on whichever post had an ID starting with 1. A shortened post ID now needs at least 6 characters, and `drafts` no longer numbers its rows
- "today" and "tomorrow" are days in the timezone the post is scheduled in, not on this machine, and an hour skipped by this machine's clock change is kept
- Media listed in a markdown file's front matter, and `media`, `metadata` and `platform_options` in JSON files, are sent instead of dropped. Front matter also takes `[a, b]` lists and quotes
- A markdown file starting with a byte order mark no longer publishes its front matter as the post
- `publish "posts/*.md"` works, sends nothing when a file is broken, and fails when nothing matches. `publish file.json` says which command reads it
- Without a terminal, a missing `--platform`, `--content` or `--yes` is an error instead of a prompt that waits forever
- A connection lost while publishing says the post may still have gone through
- An API key with a line break inside is refused without being printed. An empty `SOCIAL0_API_URL` means the default
- A failed or partly published post says how to retry only the failed accounts: `social0 publish <id>`
- `--platform` takes account UUIDs, and the same short names work on `accounts connect` and `inbox`
- `inbox dm` says when older messages exist and pages to them with `--cursor`. Replies show the warning when only part was sent
- `upload` reads the type from the file's contents, and prints the IDs of the files already uploaded when a later one fails
- `watch` and `logs` check every 15 seconds and report a rate limit; they used up the hourly request limit that publishing shares. `logs` no longer misses changes when this machine's clock is off
- `post init > post.json` writes a valid file
- `--json` prints JSON for edits, deletions, replies and `import`
- `install.sh` runs under plain `sh`, so the one-line install works on Debian and Ubuntu
- `drafts publish --time`, an empty `--schedule ""` and an empty `schedule:` in front matter are errors: they published at once. `scheduled_at:` and `timezone:` are read, and other time fields such as `publish_at:` are refused
- Front matter is read as YAML, so a comment or blank line no longer ends a list. A value that contains `: ` needs quotes
- `schedule` refuses `--content` and `--platform` next to a saved post instead of ignoring them. JSON files take `timezone` and the names `export` and the API use
- Dates such as `10.01.2027` are refused like `10/01/2027`, and "tomorrow 9am PST" is a day in PST
- `import` keeps exported drafts as drafts, and `publish` refuses a file marked `draft: true`
- `post edit` names the accounts that keep a text of their own
- UTF-16 files are read, other encodings are refused instead of sent garbled, and front matter in piped text is refused
- `status`, `post bulk-delete`, `webhooks test` and `doctor --json` exit with 1 when something failed. `webhooks delete` fails for an ID that does not exist
- A 502 or 504 while publishing says the post may have gone through. Suggested next commands keep `--workspace`
- `accounts disconnect` takes UUIDs and platform names, and refuses a name that fits several accounts. `accounts --json` has the UUIDs
- `analytics` and `inbox`: `--since` and `--until` win over `--range`, a bare `--until` date includes that day, and failed reads are named
- `post create`: Ctrl+C at the last question, or a refused time, leaves no draft behind
- Works without a writable home folder when the key is in `SOCIAL0_API_KEY`, and installs where the keychain module cannot be built
- The spinner no longer hangs on a terminal of unknown width
- The bash completion completes file names again

## [0.3.0] - 2026-11-23

### Added

- Team workspaces: `social0 workspaces [list|use|current]` and a global `--workspace <id>` flag (or `SOCIAL0_WORKSPACE_ID`). Without one, commands act on your personal accounts as before
- `social0 post bulk-delete`, `duplicate`, `again`, `events`, `auto-plug`, `auto-repost`
- `social0 webhooks [list|create|show|update|delete|deliveries|test]`
- Natural-language schedule times (`--schedule "tomorrow 9am"`) and `-y` to skip delete confirmations

 - 2026-09-04

### Added

- `social0 analytics`: live metrics for posts published through Social0: `overview` (default, with `--range`, `--since`/`--until`, `--account`, `--fresh`), `accounts`, and `post <id>`
- `social0 inbox`: comment threads and DMs from connected accounts: `comments` (default, with `--unanswered`, `--platform`, `--before` paging), `reply`, `like`, `unlike`, `hide`, `dms`, `dm <id>`, `dm-reply <id>`, and `accounts [--dms]`
- Shell completions for the new `analytics` and `inbox` commands
- `--account` accepts a numeric alias from `social0 accounts`, a platform name, or a UUID

### Changed

- Sampled or partial analytics responses print a warning so capped totals are not quoted as lifetime numbers
- `social0 inbox` follows `next_before` once when a page is empty but `has_more` is true, and otherwise prints `0 threads on this page` with the cursor instead of an ambiguous "no comments"
- A `429` from the API prints the `Retry-After` wait instead of a generic failure

### Security

- Table, key/value, and status output strip ANSI/OSC escape sequences and control characters, so a comment or DM written by another user cannot drive the operator's terminal (colour, cursor, clipboard, title)

## [0.1.2] - 2026-07-14

### Changed

- Renamed npm package to `social0` (was scoped `@social0/cli`); binary is still `social0`

### Fixed

- Print full post/media UUIDs in tables and success hints; resolve short ID prefixes client-side
- Natural-language schedule times keep local wall-clock (no UTC shift); support `in 2 hours` / `in 2 days at 3pm`
- Skip interactive schedule prompt when non-TTY or `-c`/`-p` are provided
- Accept a single JSON object (or array) for `schedule <file.json>`
- Honor `schedule` / `scheduled_at` on `import`
- Clear error for unknown platform/account refs
- `status` no longer double-prints platform lines; `update` handles unpublished package; hide stub AI commands; non-interactive `link` flags
- Stabilize numeric account IDs by connection order (`created_at`) so they don't reshuffle between runs

## [0.1.1] - 2026-07-13

### Changed

- Local credential passphrase is now optional; `social0 login` asks whether to enable it when OS keychain is unavailable
- Add `social0 login --skip-passphrase` / `--require-passphrase` and `social0 passphrase [status|set|remove]`
- `whoami` now shows Social0 user name, email, and plan (via `GET /v1/me`) instead of connected accounts

### Security

- Remove weak hostname-derived credential encryption; fallback supports optional user passphrase
- Remove `--key` flag from `login`; use masked prompt or stdin pipe instead
- Redact presigned upload URL query strings in verbose logs

## [0.1.0] - 2026-07-11

### Added

- Initial release of the official Social0 CLI
- Authentication: `login`, `logout`, `whoami`
- Account management with human-friendly numeric aliases
- Post CRUD: `post create`, `edit`, `delete`, `list`, `show`
- Publishing: `publish`, `schedule` with natural time parsing
- Media upload with progress
- Live job status polling with platform indicators
- Drafts management
- Interactive mode when run without arguments
- Output formats: table (default), `--json`, `--yaml`
- Secure credential storage (Keychain / Secret Service / Credential Manager)
- Shell completion generation (bash, zsh, fish, PowerShell)
- `doctor`, `version`, `update` commands
- `post init`, `examples` templates
- Batch mode and stdin pipe support
- Markdown publishing with front matter
- Project linking via `.social0` config
- Export/import posts
- Watch mode and live logs
- Unit and command tests
