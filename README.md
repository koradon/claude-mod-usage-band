# usage-band

A Claude Code mod that renders an always-visible, single-line usage and fleet status band underneath the prompt hint (`PromptHint`).

## What it shows

- **Claude rate limits (`5h`, `7d`):** Progress bars (`█`/`░`), rounded percentages color-coded by threshold (`<70%` green, `70–89%` yellow, `>=90%` red), and reset countdowns (`↻45m`, `↻3h`, `↻2d`). Session dollar cost is never shown.
  - Combines the Anthropic OAuth usage endpoint (`https://api.anthropic.com/api/oauth/usage`, polled at most every 10 minutes with `Retry-After` and exponential backoff up to 30 minutes) with live response-header measurements (`session.measure`) and falls back to `$.session.usage()` when nothing is cached yet.
  - Shares snapshots across sessions via the plugin store and refreshes every 30 seconds, on `prompt.submit`, and after `/clear`.
- **Additional providers via `quota-axi` (optional):** Runs `quota-axi --full --json` every 5 minutes (with backoff up to 30 minutes) and renders columns for connected providers only:
  - **Codex (`cod` / `cx`):** `5h` and `7d` windows.
  - **Cursor / Grok Build (`grk` / `gk`):** `included_usage` monthly total (or fullest monthly window), labeled `mo`. Workers on the `grok` runtime are counted here too, because Grok Build signs in with the Cursor account.
  - **Antigravity (`agy` / `ag`):** Fullest Gemini-tier `5h` and `7d` windows.
- **OpenCode (`opc` / `oc`):** Label and live-worker dots only, placed after the quota columns and immediately before `ask`. OpenCode has no quota, so the column does not come from `quota-axi` and stays up when that command fails and when no OpenCode worker is live (then it is just the dimmed label). It is the first column dropped when the terminal runs out of room, before `ask` and before any provider that has limits.
- **Firstmate live worker indicators (optional):** Scans `<FM_HOME>/state` (and any `secondmate` homes referenced via `home=` in `*.meta`) to prefix provider labels with live worker counts, including OpenCode (`harness=opencode`):
  - `●` / `●N`: actively working agents (`secondmate` checked via `.busy-state`/`.busy-gen`; `agy` checked via `bin/fm-crew-state.sh` when status logs look idle).
  - `◐`: workers paused on validation (`no-mistakes` / `validation` / `pipeline`).
  - `⏸︎`: workers waiting on tests, CI, benchmarks, or a human decision.
- **Local `llm-ask` gateway load (optional):** Queries `/v1/capacity?model=gemma-4-26B-A4B-it` and `/v1/nodes` (cached for 5 seconds, 1-second timeout) and displays `ask <busy>/<total>` (`ak <busy>/<total>` on narrow terminals, `ask -` when the gateway is unreachable or refuses the request).
  - Finds its API key the way `llm-ask` does: `ORCHESTRATOR_API_KEY`, then `~/.config/llm-home-lab/llm-ask.key`, then no key, which is what a gateway with key checking off expects. The key is only sent to the gateway, never displayed. If the key file exists but cannot be read, the band sends no request and shows `ask -`.
- **Responsive layout tiers:** Drops the OpenCode column first when space runs out. Otherwise progressively drops status text, bar length, bars, reset countdowns, provider short names, `ask` load, and finally trailing providers (always keeping Claude visible) to fit narrow terminals.

## Installation

Clone the repository and link (or copy) it into `~/.claude/mods/usage-band`:

```bash
git clone https://github.com/koradon/claude-mod-usage-band.git ~/git/claude-mod-usage-band
mkdir -p ~/.claude/mods
ln -s ~/git/claude-mod-usage-band ~/.claude/mods/usage-band
```

Restart or start a new Claude Code session to load the mod.

## Configuration

| Environment variable | Default | Description |
| --- | --- | --- |
| `FM_HOME` | `$HOME/git/firstmate` | Path to the `firstmate` directory containing `state/` and `bin/fm-crew-state.sh`. If unset and `HOME` is unset, worker dots are omitted. |
| `ORCHESTRATOR_BASE_URL` | `http://127.0.0.1:8080` | Base URL for the local `llm-home-lab` gateway (trailing `/` and `/v1` are stripped automatically). |
| `ORCHESTRATOR_API_KEY` | contents of `~/.config/llm-home-lab/llm-ask.key`, if the file exists | API key for the gateway. Set it only to override the key file. |

Optional external tools:
- `quota-axi` on `PATH` for Codex, Cursor, and Antigravity quota columns.
- A running `llm-home-lab` gateway at `ORCHESTRATOR_BASE_URL` for the `ask` capacity cell.

## Validation and tests

Run Claude Code's built-in validator and test runner from the repository root:

```bash
claude plugin validate .
claude plugin test .
```
