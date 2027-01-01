# Configuration

One TOML file, at `/config/bridge.toml` or wherever `BRIDGE_CONFIG` points. It is
read once, at startup. Any mistake in it, an unknown key included, stops the
bridge with a message that says what is wrong.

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

With that, a call with `query = "tax 2026"` and `limit = 5` runs `notes` with
exactly these arguments: `search`, `--query=tax 2026`, `--limit=5`.

## `[server]`

| Key | Meaning | Default |
| --- | --- | --- |
| `token_env` | The variable that holds the bearer token, of at least 32 characters | required |
| `port` | Port to listen on | `8080` |
| `working_directory` | Where CLIs run. Must be empty and read-only, since some CLIs look there for configuration | `/var/empty` |

## `[[cli]]`

| Key | Meaning | Default |
| --- | --- | --- |
| `name` | First part of its tools' names: lower-case letters, digits and `_` | required |
| `command` | An absolute path, or a program on `PATH` | required |
| `env_from` | Variables to pass on from the bridge's environment. Their values are treated as secrets | none |
| `env` | Variables with plain values | none |
| `timeout_seconds` | For a whole call, waiting included | `25` |
| `max_concurrent` | Processes of this CLI at once. Raise it only if the CLI can run beside itself | `1` |
| `max_output_bytes` | Output beyond this is cut, with a note that says so | `100000` |

The CLI gets `PATH`, `HOME` and the variables named here, and nothing else from
the bridge's environment.

Everything in `env_from` is removed from output, error messages and the log. Put
what is not secret, such as a server's address, in `env`: a short or common value
in `env_from` would be cut out of ordinary output too.

Keep `timeout_seconds` below the client's own timeout. Otherwise the client gives
up first, and the model never learns what happened.

## `[[cli.tool]]`

| Key | Meaning | Default |
| --- | --- | --- |
| `name` | Second part of the tool's name | required |
| `description` | What the model reads to decide when and how to call it | required |
| `args` | The command line, one entry for each argument | required |
| `params` | The parameters that the model may supply | none |
| `read_only` | Told to the client, and shapes the message after a timeout. Nothing enforces it | `false` |

A tool is advertised as `<cli>_<tool>`. That may be 64 characters at most, and the
bridge warns above 40, since some clients add a prefix and then cut the name.

### `args`

Each entry becomes exactly one argument, whatever the value holds. There is no
shell, so quotes, spaces and `$` have no meaning.

| Entry | Result |
| --- | --- |
| `"text"` | Passed as it is |
| `"{name}"` | A required parameter. Its value may not start with `-`, which rules out negative numbers |
| `"--flag={name}"` | A required parameter behind a flag. Any value is safe here |
| `{ flag = "--data", json = { amount = "{name}" } }` | `--data=` and a JSON value, built from typed parameters |

A placeholder anywhere else, such as `"prefix-{name}"`, stops startup.

### `params`

| Key | For | Meaning |
| --- | --- | --- |
| `type` | all | `string`, `integer`, `number`, `decimal` or `boolean`. Required |
| `description` | all | Shown to the model. Say what the unit is |
| `flag` | all | Makes the parameter optional, and passes it as `--flag=value`. It is then not used in `args` |
| `enum` | `string`, `integer`, `number` | The only values allowed |
| `pattern` | `string` | A regular expression that has to match the whole value |
| `max_length` | `string` | In characters. `1000` by default |
| `min`, `max` | `integer`, `number`, `decimal` | The range, both ends included |
| `decimals` | `decimal` | How many digits follow the point. Required |
| `negate` | `decimal` | Changes the sign of what the CLI gets. `false` by default |

An optional boolean passes the bare flag for `true` and nothing for `false`.
Optional flags go before the first `--` in `args`, or at the end if there is none.

**Use `decimal` for money** when the CLI wants cents. Models slip when they
convert, and `-4400` for 440.00 is easy to miss when approving. With
`{ type = "decimal", decimals = 2, negate = true, min = 1, max = 500 }` the model
sends `"440.00"` as text, and the CLI gets `-44000`. `min` and `max` apply to what
the model sends. An amount without its two decimals, such as `"44000"`, is refused.
Say in the description that the value is converted, above all if another tool shows
the CLI's own format: a model copies what it has seen.

Other values are never converted: `"5"` is not an integer. Parameters that are not
defined are refused.

## Writing a safe tool

The model may have read an email that tells it what to do. Assume that it can send
any value your definition allows, and define only what you could live with.

1. **One action, one tool.** Clients give permission by tool, so a tool that can
   read or delete depending on a parameter cannot be allowed safely.
2. **List what may be touched.** If a tool should only change certain items, put
   their IDs in `enum`. That holds whatever the model was told.
3. **Limit numbers** with `min` and `max`, and take money as a `decimal`.
4. **Put `"--"` before a bare `"{name}"`** if the CLI supports it, and prefer
   `"--flag={name}"` where there is a choice.
5. **Know what the CLI does with special values.** Some read a file when a value
   starts with `@`, or fetch a URL. Rule that out with `pattern` or `enum`.
6. **Never expose a CLI that runs what it is given**, such as `ssh`, `find` or an
   interpreter.
7. **Give the CLI a credential that reaches as little as possible.**
8. **Try the edge cases by hand.** An exit status of 0 does not prove that a CLI
   did the right thing.

[examples/actual/bridge.toml](../examples/actual/bridge.toml) applies these to a
real CLI.
