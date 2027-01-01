# cli-mcp-bridge

Serves command-line tools to MCP clients as a set of narrow, typed tools,
without giving the model a shell.

- Each action is one MCP tool, so a client can allow, ask for or block it.
- The model supplies parameter values. It never decides the shape of a command.
- Adding a CLI is configuration, not code.
- The CLIs and their credentials stay in the bridge's container.

Nothing is released yet. [docs/design.md](docs/design.md) has the design, the
threat model and the reasons.

## Configuration

One TOML file, at `/config/bridge.toml` or wherever `BRIDGE_CONFIG` points. It is
read at startup, and any mistake in it stops the bridge.

```toml
[server]
token_env = "BRIDGE_TOKEN"   # the variable that holds the bearer token

[[cli]]
name = "notes"
command = "notes"
env_from = ["NOTES_API_KEY"]                # secrets: redacted everywhere
env = { NOTES_URL = "https://notes.example" }

[[cli.tool]]
name = "search"                             # advertised as notes_search
description = "Search notes by text"
args = ["search", "--query={query}"]
read_only = true
params.query = { type = "string", max_length = 200 }
params.limit = { type = "integer", min = 1, max = 50, flag = "--limit" }
```

| Key | Meaning | Default |
| --- | --- | --- |
| `server.port` | Port to listen on | `8080` |
| `server.working_directory` | Where CLIs run. Must be empty and read-only | `/var/empty` |
| `cli.timeout_seconds` | For a whole call, waiting included | `25` |
| `cli.max_concurrent` | Processes of this CLI at once | `1` |
| `cli.max_output_bytes` | Output beyond this is cut | `100000` |
| `cli.tool.read_only` | Told to the client, and shapes the timeout message | `false` |

**Arguments.** Each entry of `args` becomes exactly one argument:

- `"text"` is passed as it is.
- `"{name}"` is a required parameter. Its value may not start with `-`.
- `"--flag={name}"` is a required parameter behind a flag.
- `{ flag = "--data", json = { amount = "{name}" } }` builds a JSON value.

A parameter with `flag` is optional and is not used in `args`.

**Parameters** have a `type` (`string`, `integer`, `number` or `boolean`), an
optional `description`, and limits: `enum`, `pattern` and `max_length` for
strings, and `enum`, `min` and `max` for numbers. Use the narrowest limits you
can, since they are what protects you when a model is misled. If a tool should
only touch certain items, list their IDs in `enum`.

## Running it

The image has no CLIs in it. Extend it with yours:
[examples/actual](examples/actual) is a complete setup for Actual Budget, with a
Dockerfile, a Compose file and the configuration.

Clients connect to `http://<container>:8080/mcp` with the token in an
`Authorization: Bearer` header. Do not publish the port: put the bridge on the
client's Docker network instead. Let the client ask for approval before any tool
that writes.

## Development

Node 26 and pnpm. `pnpm install`, then `pnpm lint`, `pnpm type-check`,
`pnpm test:unit` and `pnpm knip`. `pnpm test:e2e` builds the image and needs
Docker. Commits need [gitleaks](https://github.com/gitleaks/gitleaks).

## License

[MIT](LICENSE)
