# AI integration scaffold

This layout reserves space for the AI integration described in [`blueprint/object.md`](../../blueprint/object.md). It contains no runtime code. The current editor and Electron entry points are unchanged.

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

The first integration will target one provider and the rewrite review flow. The other provider adapters and decomposition are deferred.
