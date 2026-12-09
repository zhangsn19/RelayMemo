# RelayMemo

Carry project memory between Codex, Cursor and Claude Code. Finish a conversation in one tool, open the same workspace in another, and the new session receives notes from earlier turns. Search, edit, pin or delete those notes in a local browser library. The runtime uses Node's built-in SQLite and has zero third-party dependencies.

[简体中文](README.zh-CN.md)

## Install

Use Node.js 22.13 or newer and desktop or CLI clients with hook support. Install directly from the GitHub release:

```sh
npx --yes https://github.com/zhangsn19/RelayMemo/archive/refs/tags/v0.2.0.tar.gz install
```

From a downloaded checkout, the equivalent command is:

```sh
node bin/relaymemo.mjs install
```

This registers user-level hooks for all three clients and copies the runtime into your home directory. To enable only selected clients, append their names, for example `install codex cursor`. Open a **new chat** in each client after installation. In Codex, review the RelayMemo entries in **/hooks** and trust them once. Follow any hook trust prompts in the other clients. Run the installer again after changing your Node installation or updating this checkout.

## Try a handoff

1. Open a folder in Codex. Tell it “Decision: export project diagrams as SVG.” Let the turn finish.
2. Open **the same folder** in a new Cursor conversation. Ask which diagram format the project uses.
3. From the repository checkout, run `node bin/relaymemo.mjs dashboard`. Find the Codex entry, edit the decision, then open a new Claude Code session in the original folder to check the correction.

The installer prints the absolute path of the installed CLI. Use that path from any project directory after deleting the checkout. The dashboard shows your entire library; the pause button controls the workspace where you launched it.

## When memory moves

| Client | Automatic capture | Automatic recall |
| --- | --- | --- |
| Codex | Pairs the submitted prompt with the final assistant message at `Stop` | At session start and on matching prompts |
| Cursor | Pairs `beforeSubmitPrompt` with `afterAgentResponse` | At the start of a new conversation |
| Claude Code | Pairs `UserPromptSubmit` with `Stop` | At session start and on matching prompts |

One database on your machine serves all three tools. A completed write is available to the next recall. Existing conversations receive context when the client next runs a supported recall hook. Sessions started in remote containers, cloud agents, or on other devices have their own local storage.

The library opens on **Memories**. Local English and Chinese rules extract short project facts, decisions and preferences. Ordinary questions and acknowledgements go to the archive. Repeated statements are consolidated, and an explicit codename change updates the existing fact. Pins and hand edits protect a fact from automatic replacement. Session and prompt hooks recall only the memory library.

**Conversation archive** holds the submitted user text and final assistant text received by the hooks, including code blocks and long replies. You can search, open a turn, or follow **Source** from a derived memory. Some turns have only one side if the paired event never arrived. Attachments, private reasoning, tool traces, and pre-installation chat history are outside the hook text. v0.1 records carry a **Legacy excerpt** label; earlier truncation cannot be undone by upgrading.

**Download full backup** exports a consistent SQLite snapshot of every workspace, including both the archive and the memory library. In the terminal, use `backup /path/to/new.sqlite` for the same operation. On the same machine, agents can explicitly look up archived turns with `archive "search text"` from the project. Backups may contain sensitive text exactly as it appeared in the conversation. Store them privately.

## Organize and control memory

Run commands from the project you want to manage, using the installed CLI path printed by the installer.

| Command | What it does |
| --- | --- |
| `dashboard` | Opens the browser library. Search, filter by source or workspace, edit, pin and delete. Use `--no-open` to print the URL. |
| `doctor` | Shows each client's hook registration and latest observed event. Registration and execution are reported separately. |
| `note "Decision text"` | Adds a workspace note. |
| `shared-note "Preference text"` | Makes an explicitly shared note available in every workspace. |
| `list "query"` | Prints up to 100 matching entries from the current workspace as JSON. |
| `link "paper-project"` | Groups different folders or Git worktrees. Run in each folder with the same name. Existing local notes move into the group. |
| `pause` / `resume` | Stops or restarts both capture and recall for the current workspace. Pausing clears pending turns. |
| `uninstall` | Removes RelayMemo hook entries and preserves the library. Optionally specify individual clients. |

A Git repository root defines a workspace. Outside Git, the workspace is the exact directory reported by the client. Cursor uses the first root in a multi-root window. Global notes and explicit folder groups are useful when one tool uses a different working directory.

## Local data

The default library is `~/.relaymemo/memory.sqlite`. The dashboard binds to loopback, uses a random per-run access key and loads its assets locally. Retrieved text becomes part of the receiving agent's context and follows that agent's model-provider settings. The raw archive retains the text supplied by the client. The automatic summary rules omit fenced code and common credential patterns. Use `pause` before working on material you want excluded. Uninstall hooks before removing the data directory for a full reset.

The installer merges JSON configuration, preserves other hooks, and saves the previous file alongside each changed config as `*.relaymemo.bak`. Repair malformed JSON before retrying. Client configuration paths are `$CODEX_HOME/hooks.json` (default `~/.codex/hooks.json`), `~/.cursor/hooks.json`, and `$CLAUDE_CONFIG_DIR/settings.json` (default `~/.claude/settings.json`). Set `RELAYMEMO_HOME` consistently in your clients and shell to use a custom store.

## Development

```sh
npm test
npm pack --dry-run
```

The integration suite launches the actual installed hook commands with documented client payloads in a throwaway home directory, exercises cross-client handoffs, reinstallation, scoped pause and deletion, and checks the dashboard HTTP API. The GitHub Actions workflow runs the suite for Node 22 and 24 on macOS, Linux and Windows.

[Codex hooks](https://developers.openai.com/codex/hooks/) · [Cursor hooks](https://cursor.com/docs/hooks) · [Claude Code hooks](https://code.claude.com/docs/en/hooks) · [Apache 2.0 license](LICENSE)
