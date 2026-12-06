# X-Trend Intelligence MCP

An MCP server that lets an AI assistant answer competitive questions about X (Twitter) directly:
"What are people complaining about with Notion this week?" or "Figma vs. Sketch, who's getting
talked about?" No dashboard, no separate login.

## At a glance

![Architecture](docs/architecture.svg)

**What it is** — An MCP server exposing 8 tools over X API v2: sentiment, mentions, trends,
share of voice, complaints, keyword frequency, influencer reach and a markdown report.
Deterministic keyword scoring, no LLM, two runtime dependencies.

**Who it's for** — People who want a quick read on a competitor from inside Claude, Cursor or
ChatGPT, and who have their own X API bearer token.

**How to run it**

```bash
npm ci && npm run build
PORT=3000 npm start
```

Credential-free smoke test (`X_API_BEARER_TOKEN` unset):

```bash
curl -s http://localhost:3000/health
curl -s -X POST http://localhost:3000/mcp -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"smoke","version":"0"}}}'
curl -s -X POST http://localhost:3000/mcp -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
```

Calling any tool needs a real token; the hosted `/api/mcp` answers 401 without one, even for `initialize`.

**Deliberately not built**

- Stored credentials or OAuth login — the caller brings their own X API bearer token.
- LLM inference — sentiment is keyword scoring only.
- Database or persistence — nothing is stored.
- Sessions and SSE streaming — `GET /mcp` returns 405.
- Automated tests — none in this repo.

### Verified locally (2026-12-06)

- `npm ci && npm run build` exited 0 on Node v22.23.4.
- With `X_API_BEARER_TOKEN` unset, `PORT=3917 node dist/server.js` served `/health` (`status: ok`, `x-trend-intelligence-mcp`).
- `initialize` returned serverInfo `x-trend-intelligence` 1.0.0; `tools/list` returned 8 tools.
- `scoreTweet('Love the new release, setup was fast and easy')` → label `positive`, positive_words `[love, fast]`.
- Tool calls that hit X were not run; no token was used.

## Problem

Social listening tools are built for an analyst sitting in a dashboard, and they are priced for
it (Brandwatch and Talkwalker run from hundreds of dollars a month into five figures a year).
The people who want a quick read on a competitor already work inside Claude, Cursor or ChatGPT.
The official X MCP server exposes raw API calls, so the assistant gets a pile of posts and has to
do the analysis itself, differently every time.

## What it does

It wraps the X API v2 with eight analysis tools an assistant can call:

| Tool | Answers |
|---|---|
| `analyze_competitor_sentiment` | How do people feel about a competitor right now? (score from -1 to +1, breakdown, top posts) |
| `track_brand_mentions` | How much is a brand being talked about, and is engagement going up or down? |
| `detect_trending_topics` | What's trending for a location? |
| `compare_share_of_voice` | Who gets the most mentions and engagement among 2 to 5 competitors? |
| `identify_complaints` | What are the complaints about a brand, grouped by category, with links to the posts? |
| `monitor_keyword_frequency` | How often does a keyword show up over a time window? |
| `analyze_influencer_reach` | How big is an account's reach, what's its engagement rate, and which posts did best? |
| `export_intelligence_report` | All of the above for one brand, written up as a markdown report |

## How it works

- **Deterministic scoring, no LLM inside.** Sentiment uses a fixed positive/negative keyword
  lexicon (`src/lib/sentiment.ts`); complaints are bucketed by keyword rules
  (`src/lib/utils.ts`). The same posts always give the same score, there's no per-token cost,
  and anyone can read exactly why a post counted as negative. The assistant that calls the tool
  does the interpretation.
- **Bring your own X token.** Each request carries the caller's X API bearer token in the
  `Authorization` (or `x-api-key`) header. The server never stores it, and X bills the caller
  directly for reads.
- **One fresh server per request.** `createServer(token)` in `src/index.ts` builds a new
  `McpServer` with the token scoped to that instance, so nothing leaks between requests. This
  also fixed a production bug: reusing one server across serverless invocations throws "Already
  connected to a transport".
- **Stateless Streamable HTTP with JSON responses.** Serverless functions hang on open SSE
  streams until the platform timeout, so both entry points run the MCP transport in stateless
  mode with `enableJsonResponse: true`.
- **Two entry points over one core.** `api/mcp.ts` is the Vercel serverless function;
  `src/server.ts` is a plain Node HTTP server (`POST /mcp`) for local use and the MCPize
  marketplace runtime. Both call the same `createServer`.
- **Thin API client.** `src/lib/x-api.ts` covers the three X v2 endpoints the tools need
  (`/tweets/search/recent`, `/users/by/username/:name`, `/trends`) and turns X errors into
  readable tool errors. A missing token comes back as a 401 with a hint, not a stack trace.

## Stack

TypeScript (strict, ESM), Node 20+, `@modelcontextprotocol/sdk`, Zod for tool input schemas,
Vercel serverless functions. Two runtime dependencies.

## Run it

Use the hosted endpoint by adding it to your MCP client config:

```json
{
  "mcpServers": {
    "x-trend-intelligence": {
      "url": "https://x-trend-intelligence-mcp.vercel.app/api/mcp",
      "headers": { "Authorization": "Bearer YOUR_X_API_BEARER_TOKEN" }
    }
  }
}
```

Or run it locally:

```bash
npm ci
npm run build
PORT=3000 npm start            # serves POST http://localhost:3000/mcp
```

Smoke test (lists the eight tools; calling one needs a real X token):

```bash
curl -s -X POST http://localhost:3000/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

Health check for the hosted copy: https://x-trend-intelligence-mcp.vercel.app/api/health

## Status

Version 1.0, live on Vercel. The problem framing, competitive comparison and pricing model are
in [PRODUCT_SPEC.md](PRODUCT_SPEC.md); the marketplace listing copy is in
[MARKETPLACE_LISTING.md](MARKETPLACE_LISTING.md). The keyword lexicon is the known weak spot:
it misses sarcasm and domain vocabulary. That was a deliberate trade for zero inference cost and
scores anyone can audit. There is no automated test suite yet.

## License

MIT
