# pi-essence-browser

A [Pi](https://github.com/earendil-works/pi-mono) package that connects Pi to an [Essence](https://github.com/ruchit-p/essence) server for web search, clean Markdown retrieval, Chromium-backed rendering, and crawling.

## Install

```bash
pi install git:github.com/damanijb/pi-essence-browser
```

Restart Pi or run `/reload` after installation.

## Configure endpoints

The extension stores its configuration in `~/.pi/agent/essence.json` and defaults to:

- Remote: `http://remote-server:8080`
- Local: `http://localhost:8080`
- Active endpoint: remote

Use the `/essence` command to configure or switch endpoints:

```text
/essence status
/essence use remote
/essence use local
/essence config remote https://essence.example.internal
/essence config local http://localhost:8080
```

`/essence config <mode> [URL]` makes that endpoint active. Supply no URL to restore the default endpoint for that mode.

## Agent tools

- `essence_search` — DuckDuckGo-backed web search, optionally scraping result pages.
- `essence_scrape` — retrieve a URL as LLM-ready Markdown with `auto`, `http`, or Chromium `browser` rendering.
- `essence_crawl` — crawl multiple pages while respecting `robots.txt` and configured rate limits.

Tool output is capped at Pi's standard 50 KB / 2,000-line limit.

## Environment defaults

Set these before launching Pi to override the first-run defaults:

```bash
export ESSENCE_REMOTE_URL=http://remote-server:8080
export ESSENCE_LOCAL_URL=http://localhost:8080
export ESSENCE_MODE=remote # or local
```

Once `~/.pi/agent/essence.json` exists, slash-command configuration takes precedence.

## Development

```bash
pi -e ./extensions/essence-browser.ts
```

Essence exposes its REST API at `/api/v1` and a health endpoint at `/health`.

## Security

An Essence server fetches URLs requested by its clients. Keep remote deployments on trusted networks or protect them with an authenticated reverse proxy; do not expose an unauthenticated instance directly to the public Internet.

## License

[MIT](LICENSE)
