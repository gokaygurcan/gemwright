# <img src="https://cdn.jsdelivr.net/npm/gemwright@latest/.github/small-forge.png" align="left" alt="Forge your own shard" width="50" height="50" /> Gemwright — Forge your own shard

[gemwright.org](https://gemwright.org) · [Documentation](https://gemwright.org/docs)

Intent-driven autonomous agents (idaa) for Gemwright shards.

## Usage

Run locally against a shard:

```sh
bun run --cwd packages/idaa dev
```

Or from the workspace root:

```sh
bun run dev:idaa
```

## Generated data

idaa reads the client map files from the repository's `files/` directory and its own catalogs:

- `catalogs/world.json`: banks, healers and other places residents know.
- `catalogs/vendors.json`: where each kind of shopkeeper that buys from players stands in Trammel, from a ServUO `Spawns/trammel.xml`. Regenerate with `bun run --cwd packages/idaa generate:vendors --servuo <path/to/ServUO>`.
- `catalogs/grounds.json`: Trammel hunting grounds outside the dungeons, from a ServUO's `Spawns/trammel.xml` and `Data/Regions.xml`: spawners of creatures that attack on sight, a short walk apart, with what lives there and how many at once. Regenerate with `bun run --cwd packages/idaa generate:grounds --servuo <path/to/ServUO> [client files directory]`; grounds keep the names they already have.
- `catalogs/teleporters.json`: Trammel teleporters, from a ServUO `Data/teleporters.csv`. Regenerate with `bun run --cwd packages/idaa generate:teleporters <path/to/teleporters.csv>`.
- `data/way-<hash>.bin`: the Trammel way graph residents route on, on foot, by teleporter and by public moongate. Its name is a hash of the map files and the teleporter catalog; the same inputs always build the same file. The agent builds it on first start when missing, or build it ahead with `bun run --cwd packages/idaa generate:way [client files directory]`.

## Configuration

Bun loads `.env` files automatically.

| Variable | Default | Description |
| --- | --- | --- |
| `SHARD_HOST` | `127.0.0.1` | Shard hostname or IPv4 address |
| `SHARD_PORT` | `2593` | Shard TCP port |
| `SHARD_CLIENT_VERSION` | `7.0.45.1` | Classic client version reported during login |
| `SHARD_TIMEOUT_MS` | `15000` | Socket and protocol wait timeout in milliseconds |
| `IDAA_PROVIDER` | `cloudflare` | Decision provider: `cloudflare`, `typesafe`, `ollama`, `openai`, or `openrouter` |
| `IDAA_MODEL` | provider default | Model identifier (e.g. `@cf/cloudflare/clef-flash`, `jev-latest`, `tev1`, `openai/gpt-4o-mini`) |
| `CLOUDFLARE_ACCOUNT_ID` | — | Required when `IDAA_PROVIDER=cloudflare` |
| `CLOUDFLARE_API_TOKEN` | — | Required when `IDAA_PROVIDER=cloudflare` |
| `TYPESAFE_API_KEY` | — | Required when `IDAA_PROVIDER=typesafe` |
| `OLLAMA_HOST` | `http://127.0.0.1:11434` | Local Ollama host when `IDAA_PROVIDER=ollama` (requires Ollama 0.35+ for `/v1/systemone`) |
| `OPENAI_API_KEY` | — | API key for `openai` / `openrouter` (or `OPENROUTER_API_KEY`) |
| `OPENAI_BASE_URL` | provider default | Base URL for OpenAI-compatible endpoints |
| `IDAA_DB_PATH` | `packages/idaa/data/idaa.sqlite` | SQLite database path for accounts and experiences |
| `IDAA_LOG_RAW` | `0` | Set to `1` to also log raw AI HTTP JSON and hex shard packets |

## Exports

- `@gemwright/idaa`
- `@gemwright/idaa/ai`

## License

MIT
