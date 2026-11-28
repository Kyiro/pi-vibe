# pi-vibe

<img align="right" src="./.github/assets/pi-mistral.svg" height="100px" alt="mistral pi logo">

A [pi](https://pi.dev) provider for Mistral that sends the same requests as the [Vibe](https://github.com/mistralai/mistral-vibe) CLI, headers included. This bypasses Mistral's [update](https://www.reddit.com/r/MistralAI/comments/1y3nr3a/vibe_update_vibe_allowance_changes) that counts third-party coding tools as API usage, since the traffic looks like Vibe's own.

## Install

```bash
pi install npm:pi-vibe
```

Or straight from the repository:

```bash
pi install git:github.com/Kyiro/pi-vibe
```

## Sign in

Run `/login`, choose your preferred authentication method and choose "Mistral Vibe" and proceed as normally. An existing Vibe setup needs nothing as `MISTRAL_API_KEY` and `~/.vibe/.env` are read as-is.

Models come from pi's Mistral catalog, so pick one with `/model`. To add a model pi does not list, declare it in `models.json` under `mistral-vibe`.

## Configuration

All optional.

| Variable | Purpose |
|---|---|
| `MISTRAL_VIBE_API_BASE` | API host |
| `MISTRAL_VIBE_CONSOLE_BASE` | Console host used for browser sign-in |
| `MISTRAL_VIBE_VERSION` | Vibe version stamped in requests, when a newer Vibe ships |
| `MISTRAL_VIBE_NO_BROWSER` | Set to `1` to print the sign-in URL instead of opening a browser |
| `MISTRAL_VIBE_MAX_TOKENS` | Cap output tokens per turn |

## License

MIT — see [LICENSE](./LICENSE).
