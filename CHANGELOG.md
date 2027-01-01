# Changelog

What changed for the people who run this, newest first.

## Unreleased

## v0.1.0

### Added

- Command-line tools as MCP tools over Streamable HTTP, each defined in one TOML
  file with typed, limited parameters.
- A `decimal` type for money, so that a model sends `"84.32"` and the CLI gets
  `-8432`.
- A container image to extend with your own CLIs, and a complete example for
  Actual Budget.
