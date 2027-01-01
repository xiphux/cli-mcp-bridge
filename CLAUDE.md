# CLAUDE.md

Serves command-line tools to MCP clients over Streamable HTTP, each action as
one typed tool. It holds the CLIs' credentials, and the callers are language
models that read untrusted text such as email. A mistake in how arguments are
built leaks a credential or changes someone's financial records, so treat that
code as the security boundary.

`docs/design.md` is the agreed design. Where the code has to differ, change the
design in the same commit and say why.

## Commands

- `pnpm lint` checks, `pnpm format` writes, with safe lint fixes
- `pnpm type-check`, `pnpm test:unit`, `pnpm knip`
- `pnpm test:e2e` builds the image and runs it, and needs Docker
- One test file: `node --test tests/unit/NAME.spec.ts`

Run them one at a time.

## Layout

- `src/arguments.ts`: the security boundary. Checks definitions at startup and
  values on every call, and builds the argument array.
- `src/config.ts`: everything that can stop startup
- `src/bridge.ts`: one call from start to log line, with `queue.ts`,
  `execute.ts` and `redact.ts`
- `src/server.ts`: HTTP, the token and MCP
- `examples/actual/`: a complete deployment. A test keeps it valid.
- `tests/fixtures/fake-cli.ts`: what the tests run instead of a real CLI

## Rules

- `src/` knows no particular CLI or client. What is specific to one belongs in
  configuration. A test holds this.
- The bridge checks arguments itself. Do not rely on the MCP SDK or the client
  to enforce the schema.
- A new rule in `arguments.ts` needs a test that fails without it.

- This repository is public. Nothing from `*.local.md` may appear in committed
  files, commit messages or test data, and neither may real hostnames,
  addresses, budget IDs or bill amounts.
- Tests use a fake CLI. They never need a real server or a real credential.
- Node runs the TypeScript directly, so there is no build step. Use only syntax
  that can be erased, and `.ts` in relative imports.
- `tests/unit/` mirrors `src/`, with `.spec.ts` for the tests of a file.
- `node --test` rather than Vitest: the suite is small and needs no DOM.
- Commits need gitleaks installed. The hook refuses them without it.

## Setup still to do

Stages from the project conventions. Remove each line when it is done.

First push:

- CI with one `checks` job: dependency audit, gitleaks, actionlint, zizmor,
  hadolint, then lint, types, tests and knip
- Coverage floor in CI
- Renovate, extending the shared preset, with digest pins for the base images
- GitHub settings: merge commits only, automerge, protected default branch,
  read-only workflow token, secret scanning and push protection

First release:

- `CHANGELOG.md`, its check in CI, and the rule here for what earns a line
- Release workflow: version tags only, full CI first, and the publishing job
  cannot write to the repository
- CI starts the image and calls a tool through it, before and after publishing
- Grype scan and the `release-due` workflow
- Release tags that cannot be moved or deleted
