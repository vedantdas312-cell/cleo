# Cleo voice sources and boundaries

Chosen stack: OpenAI Realtime Agents SDK for microphone conversation, native OpenAI speech and function calls; selected Qwen Audio Agent lifecycle modules for turn correlation and background-result timing. No Qwen service credential, ElevenLabs integration or custom voice-provider adapter is required.

## Imported source

Qwen Audio Agent is pinned to `b648b5e116822f0265a72835890606318e08d9c6` from https://github.com/QwenAudio/qwen-audio-agent. These files are copied unchanged into `src/vendor/qwen-audio-agent`:

- `server/src/voice/turn-correlation.mjs`
- `server/src/voice/realtime-turn-state.mjs`
- `server/src/voice/announcement/announcement-window.mjs`

The upstream Apache-2.0 LICENSE and NOTICE are retained alongside them. `src/voice-policy.mjs` adapts the behavior in `config/frontend-agent/PROMPT.md` and result/progress instructions in `server/src/frontend/frontend-tools.mjs` into English for Cleo: natural speech, no filler, truthful accepted/progress/completed states, correct continuation of existing work, explicit cancellation and no reading internal IDs aloud. Cleo adds contract-context and native visual-tool rules, omits unrelated tools and keeps voice activation explicit.

The OpenAI Agents SDK is pinned in package-lock.json, licensed MIT, and obtained from its official npm package. Provider authentication and audio protocol use the official SDK. Cleo supplies native microphone/playback I/O and its own bounded presentation tools.

## Intended interaction

Control-C explicitly opens a conversation. Hover silently identifies a candidate clause. Speech start binds its screen context to the turn. At end of speech Cleo answers, glides to fresh visible wording, and uses a notepad where useful. Follow-ups retain the topic despite pointer drift. Interruption stops reply audio and pending marks; separately accepted work survives until explicitly cancelled. Results wait until both speech and local audio playback are quiet.

This integration does not import the Qwen desktop UI, wake-word listener, shell/coding agents, user memories, scheduled tasks, arbitrary MCP servers or unrelated tools. No proprietary recovered HeyClicky source or prompts are imported. Its observed speech/drawing coordination informs the product requirements only.

## Verification

Local lifecycle tests cover speech/playback gating, interrupted-response rejection, tool continuation and closed-session cleanup. Live provider, microphone, interruption timing and native presentation acceptance require separate end-to-end verification; these tests alone do not establish that voice works.
