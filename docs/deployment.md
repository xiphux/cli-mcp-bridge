# Deployment

The bridge is a container image, `ghcr.io/xiphux/cli-mcp-bridge`, for amd64 and
arm64. It holds no CLIs, so you build a small image of your own on top of it.

## Images

| Tag | What it is |
| --- | --- |
| `1.2.3`, `1.2`, `1`, `latest` | Releases. There are none yet |
| `main` | The newest commit. Moves with every change |
| `sha-<commit>` | One commit. Only the newest 20 are kept |

Each image ran a tool on both architectures before it got its tag.

## Setting it up

[examples/actual](../examples/actual) is a complete deployment for Actual Budget.
Copy the directory and change it, or start from these steps.

**1. Add your CLI to the image.** Installing needs root, and the bridge must not
run as root. Pin both versions:

```dockerfile
FROM ghcr.io/xiphux/cli-mcp-bridge:main
USER 0
RUN npm install -g some-cli@1.2.3
USER 1000
```

The base is Alpine, with Node and npm. `apk add` works as well.

**2. Write `bridge.toml`**, as [configuration.md](configuration.md) explains.

**3. Put the secrets in a file of their own**, readable only by you
(`chmod 600`), and never in git. Make the bridge token with
`openssl rand -hex 32`.

Do not point `env_file` at a file that other services share. The bridge only
passes on what `env_from` names, but it has no reason to hold the rest.

**4. Add the service** to the Compose file of your MCP client, or to one of its
own that joins the client's network:

```yaml
services:
  notes-bridge:
    build: ./notes-bridge
    restart: unless-stopped
    init: true
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    tmpfs: [/tmp]
    volumes:
      - ./notes-bridge/bridge.toml:/config/bridge.toml:ro
      - notes-cache:/cache
    env_file: ./notes-bridge/.env

volumes:
  notes-cache:
```

- `init` reaps processes that a CLI leaves behind.
- With `read_only`, only `/cache` and `/tmp` can be written. Point the CLI's data
  directory at `/cache`, which survives a new container.
- **Publish no port.** Containers on the same network reach the bridge at
  `http://notes-bridge:8080/mcp`, and nothing else can. The bridge speaks plain
  HTTP, so a client on another machine needs a reverse proxy with HTTPS.

**5. Start it**, and look at the log:

```bash
docker compose up -d --build notes-bridge
docker compose logs notes-bridge
```

It lists the tools it serves, or says what is wrong with the configuration.

One bridge can serve several CLIs, but they run as the same user and could read
each other's credentials. Run a bridge of its own for each sensitive one.

## Connecting a client

Any client works that supports MCP over Streamable HTTP:

- URL: `http://<service>:8080/mcp`
- Header: `Authorization: Bearer <the bridge token>`

**Let the client ask for approval before any tool that writes.** The bridge keeps
a value within its limits, but cannot know whether it is right.

### GlyphStream

In GlyphStream's `config.toml`:

```toml
[[mcp_servers]]
id = "notes"
display_name = "Notes"
transport = "http"
url = "http://notes-bridge:8080/mcp"
auth = "per_user"
```

Restart it, then enter the bridge token under **Settings → MCP servers**. With
`per_user`, only people who enter the token see the tools. With `global`, every
user of the instance would. Switch on "Always allow" for read-only tools at most.

## Running it

**Changing the configuration** takes a restart:
`docker compose restart notes-bridge`. Changing `.env` takes a new container:
`docker compose up -d notes-bridge`.

**Upgrading**: change the version in your Dockerfile, then run
`docker compose up -d --build notes-bridge`. If you follow a tag that moves, such
as `main`, run `docker compose build --pull notes-bridge` first. To go back, put
the old version in again. The bridge itself stores nothing.

**The log** has one JSON object per line. Each call has the tool, its parameters,
the outcome, the exit code and the duration:

```json
{"time":"2026-01-05T09:30:00.000Z","tool":"notes_search","outcome":"ok","params":{"query":"tax"},"exit_code":0,"duration_ms":412}
```

Output is left out, and secrets are redacted. Parameters are not secret to the
bridge, so the log is as private as what the model sends.

| `outcome` | Meaning |
| --- | --- |
| `ok` | The command exited with 0 |
| `failed` | It exited with something else, or could not start |
| `timeout` | It took too long, or waited too long for its turn |
| `cancelled` | The client left before it started, or the bridge was stopping |
| `rejected` | The arguments broke the definition. Nothing ran |

**Health**: the image checks `/healthz` by itself, which needs no token. It tells
that the bridge answers, not that the CLI works.

## Troubleshooting

| Problem | Cause |
| --- | --- |
| `cannot start: ... is not set` | The variable is missing from `.env`, or `env_file` is missing from the Compose file |
| `cannot start: ... is neither an absolute path to a program nor one on PATH` | The CLI is not in the image. Did the build use your Dockerfile? |
| The client gets 401 | It sends no token, or another one |
| The client gets 403 | The request came from a web page, or a proxy added an `Origin` header |
| The client cannot resolve the name | The two containers share no Docker network |
| `outcome` is `timeout` with `not started` | Earlier calls to the same CLI were still running |
| The CLI cannot write a file | Its data directory is outside `/cache` and `/tmp` |
| The CLI cannot reach its server | Try the address from inside: `docker compose exec notes-bridge wget -qO- http://server:port` |

**After a timeout, a write may still have happened**, or may take effect when the
CLI next runs. Look at the current state before trying again. The bridge never
retries.
