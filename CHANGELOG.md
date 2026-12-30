# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.1.0] - 2026-12-30

### Added
- Blue handheld-console icon: `icon.svg` and `favicon.ico` for browser tabs, and
  `apple-touch-icon.png` for the iPhone home screen (labelled "BluPixel").

### Changed
- The "BluPixel Advance" wordmark on the handheld shell is now uppercase italic and engraved
  into the shell, with its colours mixed from the shell colour so it works on every skin.
- API routes default-export `{ fetch: handler }` so Vercel runs them as Web-standard handlers.

### Fixed
- The local dev server serves `.ico` files with the right content type.

## [1.0.0] - 2026-12-29

### Added
- Initial release: Game Boy Advance / Game Boy / Game Boy Color emulator web app (mGBA core)
  with password sign-in, cloud saves and library import/export.
