# cli-mcp-bridge

Serves command-line tools to MCP clients as a set of narrow, typed tools, without
giving the model a shell.

- **Each action is one MCP tool**, so a client can allow, ask for or block it.
- **The model supplies values, never the shape of a command.** Each value has a
  type and limits, and becomes exactly one argument.
- **Adding a CLI is configuration**, not code.
- **Credentials stay in the bridge's container.** The model and the client never
  see them, and they are redacted from output.

```
MCP client ──HTTP, bearer token──▶ cli-mcp-bridge ──spawn──▶ your CLI ──▶ its server
```

It was made for [GlyphStream](https://github.com/xiphux/glyphstream), a
self-hosted chat frontend, and works with any client that supports MCP over
Streamable HTTP.

## Example

```toml
[server]
token_env = "BRIDGE_TOKEN"

[[cli]]
name = "notes"
command = "notes"
env_from = ["NOTES_API_KEY"]

[[cli.tool]]
name = "search"
description = "Search notes by text"
args = ["search", "--query={query}"]
read_only = true
params.query = { type = "string", max_length = 200 }
```

The client sees one tool, `notes_search`, with one parameter. A call runs
`notes search --query=…` and returns what it printed.

## Getting started

The image, `ghcr.io/xiphux/cli-mcp-bridge`, has no CLIs in it. You extend it with
yours. [examples/actual](examples/actual) is a complete setup for Actual Budget:

1. Copy the directory, and copy `.env.example` to `.env`.
2. Fill in `.env`, and adapt `bridge.toml`.
3. Run `docker compose up -d --build`.
4. Point your client at `http://actual-bridge:8080/mcp`, with the token from
   `.env`.

There is no release yet, so the example follows `main`.

## Security

The callers are language models that read untrusted text, so the bridge expects
hostile values:

- It checks every call itself, and refuses anything the definition does not allow.
- No value can become a flag, a second argument or a shell command.
- The CLI gets only the variables you name, and runs in an empty directory.
- The bridge needs a token, refuses requests from web pages, and runs without root
  in a read-only container.

**What it cannot do is tell whether an allowed value is right.** A convincing fake
bill can still propose a wrong amount within your limits. Keep the limits narrow,
and let the client ask before any tool that writes.

The container's outgoing network is not restricted, so pin the versions of your
CLIs and give them credentials that reach little. The full threat model is in
[docs/design.md](docs/design.md).

## Documentation

- [Configuration](docs/configuration.md): every key, and how to write a safe tool
- [Deployment](docs/deployment.md): images, Docker Compose, clients, upgrades, the
  log and troubleshooting
- [Design](docs/design.md): the threat model, the decisions and what is planned
- [Changelog](CHANGELOG.md)

## Development

Node 26 and pnpm. Node runs the TypeScript directly, so there is no build step.

```bash
pnpm install
pnpm lint          # `pnpm format` fixes
pnpm type-check
pnpm test:unit
pnpm knip
pnpm test:e2e      # builds the image, needs Docker
```

Commits need [gitleaks](https://github.com/gitleaks/gitleaks).

## License

[MIT](LICENSE)
