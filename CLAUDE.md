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
- `pnpm test:coverage` is what CI runs: the unit tests, with a floor
- `pnpm test:e2e` builds the image and runs it, and needs Docker. `E2E_IMAGE`
  names an existing image to run instead.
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

## CI and releases

- `ci.yml` has one job, `checks`. `docker.yml` calls it, then builds, tries and
  tags the image, for pushes to `main` and for version tags.
- An image is pushed without a tag, called on both architectures, and tagged only
  then. The jobs that can publish install no dependencies.
- The checks take a few minutes, so there is no cache and nothing that skips
  tests which already passed.
- Coverage has a floor in `test:coverage`. Raise it as coverage grows.
- `CHANGELOG.md` is edited in the commit that makes the change, under
  `## Unreleased`. What earns a line is what someone who runs the bridge would
  notice: configuration, behavior, the image, security. Not refactors, tests, CI
  or fixes to something never released. Dependency updates get one line at
  release.
- To release, set the version in `package.json`, give its changes a `## vX.Y.Z`
  section and point `examples/actual/Dockerfile` at the version, in one commit.
  Renovate does not look at examples. Push to `main`, which the owner may do past
  its protection, wait for it to pass, then push the tag `vX.Y.Z`.
- To roll back, release a new patch version. Never move a tag.

## Setup still to do

- GitHub settings: merge commits only, automerge, protected `main` that requires
  `checks`, read-only workflow token, Dependabot alerts, secret scanning, push
  protection, and release tags that cannot be moved or deleted
- Make the package public on GitHub after the first image is published
- At the first release: take `main` and "no release yet" out of the README,
  `docs/deployment.md` and `docs/design.md`
