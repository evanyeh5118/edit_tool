# AI integration scaffold

This layout reserves space for the AI integration described in [`blueprint/object.md`](../../blueprint/object.md). No live provider is wired up. The existing offline graph panel (`app/ui/graph.mjs`) uses `app/project/` for SQLite storage, conservative LaTeX decomposition, and version history.

| Path | Planned responsibility |
| --- | --- |
| `app/ui/ai/` | Renderer UI for module chat, context preview, cancellation, and version diffs. No credentials or direct provider calls. |
| `app/ai/` | Electron main-process service for chat, rewrite, and decomposition: context selection, request limits, response validation, cancellation, and credential access. |
| `app/ai/providers/` | Provider adapters for OpenAI Responses, Anthropic Messages, and Gemini GenerateContent. Translate requests and normalize responses without owning manuscript state. |
| `app/project/` | Local project state: graphs, module versions, module chats, and generation provenance. Separate from provider state. |
| `tests/ai/` | Future fake adapter and tests for context scope, cancellation, validation, and non-destructive edits. No live API calls by default. |

## Integration boundaries

- `app/main.cjs` and `app/preload.cjs` remain the Electron entry points. Future AI operations will use narrow, validated IPC; the renderer will not import the AI service or provider adapters.
- AI is opt-in. Keys stay in OS-backed credential storage. Users can inspect the selected context before it leaves the app; the model has no direct filesystem, shell, or browsing access.
- A rewrite proposes a new, inactive version. A decomposition proposes a graph over unchanged LaTeX slices. Neither operation overwrites source or changes manuscript assembly automatically.

The first provider integration will target one provider and the existing rewrite review flow. Other adapters and AI-assisted decomposition are deferred. The offline decomposition materializer already validates proposals against locally recognized boundaries and reconstructs source from original slices.
