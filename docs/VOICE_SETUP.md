# Genie Live Voice Setup & Safety Guide — Phase 7

## 1. Overview

Twiggy Genie offers two browser-native voice features with **zero paid audio dependencies** and **zero raw audio sent to Gemini/Groq**:

1. **Voice Dictation (optional):** Microphone icon in the text composer fills the input box for editing before sending.
2. **Genie Live (hands-free conversational mode):** Dedicated half-duplex voice session (`idle → requesting_permission → listening → transcribing → thinking/executing → speaking → listening`) with manual interruption, mute controls, language selector, and full visual cart/approval cards.

## 2. Supported Browsers & Microphone Permissions

- **Recommended:** Google Chrome and Microsoft Edge (desktop & Android) supporting `SpeechRecognition` / `webkitSpeechRecognition` and `SpeechSynthesis`.
- **Partial / fallback:** Firefox and browsers without Web Speech API automatically display a clear unsupported message and fall back smoothly to text mode.
- **Secure context required:** Microphone access works on `http://localhost` during development and requires **HTTPS** in production deployments.
- **Privacy disclosure:** Browser `SpeechRecognition` implementations may transmit audio to the browser vendor's remote speech recognition service (not completely offline/local). Raw microphone recordings are **never** stored by Twiggy or forwarded to Gemini/Groq.

## 3. Language Support

- **English (India)** (`en-IN`)
- **Hindi / Hinglish (India)** (`hi-IN`)

Browser recognition quality varies for code-switched Hinglish utterances; transcripts are preserved verbatim and passed to the existing Genie agent without requiring strict English grammar.

## 4. Safe Voice Checkout Rules

- Previewing an order speaks the exact total, restaurant, and ETA without placing it.
- Only clear confirmations (`"Yes, confirm my order"`, `"Confirm the order"`, `"Haan order confirm karo"`) execute checkout when a valid preview is active and recognition confidence is adequate (`>= 0.65` when exposed).
- Ambiguous speech (`"maybe"`, `"I think so"`, `"what is the total?"`) and negated phrases (`"don't confirm"`, `"cancel"`) **never** place an order.
- Orders **above ₹2,000** still require clicking **Approve High-Value Order** on screen first.

## 5. Manual Hardware Verification Checklist

Automated CI tests mock browser speech APIs; real microphone/speaker behavior should be verified manually in Chrome/Edge:

1. Start backend (`npm run dev:server`) and frontend (`npm run dev:web`).
2. Open `http://localhost:5173/genie` and click **Genie Live**.
3. Grant microphone permission; confirm the orb turns orange (`Listening…`).
4. Speak: _"Find vegetarian food under 300 rupees."_ → verify concise spoken summary (no Markdown/tables/UUIDs read aloud) and full cards visible on screen.
5. Verify microphone pauses while Genie speaks and automatically resumes after speech completes.
6. Test **Interrupt** while Genie is speaking → audio stops immediately and listening resumes.
7. Speak: _"Make it two"_ and _"Actually make it one"_ → verify exact quantities in Cart Panel.
8. Test ending voice mode → conversation persists identically in text chat and survives page refresh (`/genie/<conversationId>`).
