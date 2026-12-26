# Calls through a voice service

A call through a voice service with the bot as the brain. How it works is in
[voice-mode.md](../voice-mode.md). These checks use a stand-in for each service
(`apps/server/voice/stand-in/`), which speaks the service's messages from a script and
a tone for a voice, and the fake engines, in a disposable workspace. They need no key,
no microphone and no signed-in engine.

## The server

```sh
pnpm exec vp test run apps/server/voice/services.test.ts apps/server/voice/elevenlabs-agents.test.ts
pnpm exec vp test run apps/server/voice/services.e2e.test.ts apps/server/voice/call.e2e.test.ts
pnpm exec vp test run apps/server/voice/controller.test.ts apps/server/voice/opening.test.ts apps/server/live-call-record.test.ts
```

`apps/server/voice/services.test.ts` runs one list of cases against all five services:
talk, interrupt, a job, a result at a pause, a quiet note, a refused key, a used-up
allowance and a dropped line. `apps/server/voice/services.e2e.test.ts` holds one call
through each on the real server.

`apps/server/voice/call.e2e.test.ts` starts the real server and a page's side of the sound socket that
plays in real time. It holds calls that:

- hand over a job, go on talking and hear the result, also from a thread the bot
  worked on in the background;
- answer the bot's question and its approval by voice;
- keep both sides' words, out of the bot's prompts and the log, until the chat goes;
- meet a refused key, a used-up allowance, no key, no connection, a failing service
  and a second call, each with its own reason;
- leave no key in the log, the trace or an answer.

Both whole-server tests are POSIX-only: their fakes are shebang scripts.

## The page

```sh
pnpm exec vp test run apps/web/src/lib/call apps/web/src/components/voice/call/call.dom.test.ts apps/web/src/components/CallRecordRow.test.ts apps/web/src/components/ChatView.via-call.test.ts
```

```sh
TAKO_UI_E2E=1 pnpm exec vp test run scripts/testing/call-bar.e2e.test.ts --maxWorkers=1
```

The bar on the message box in the whole app, in headless Chrome with a real mouse and wheel and a
stand-in call: what was said can be scrolled back and follows the newest line again from the
bottom, and from hang-up to the call's line in the chat the bar fades where it is and the last
message moves once, with its position read on every frame.

## Sound, in Google Chrome

```sh
node --experimental-strip-types scripts/voice-call-check.ts
```

Builds the page, opens it in headless Chrome with a recording as its
microphone (spoken by `espeak-ng`, or `--recording FILE.wav`), and holds one call of
about a minute: a greeting, a job for the bot, a question while it works whose answer
ends just before the person speaks again, a long story, and the job's result. Two seconds
after the answer to the recording's last line can be heard, the person speaks over it. A
voice that ends within a second of that by itself counts as "not tried". It prints when
each message came and fails when the voice is audible more than 200 ms after the server
said stop, a voice is stopped after its end, or what left the speaker does not fit the
milliseconds the page says were heard, give or take 100. Those count all the sound that
played, the near silence around speech too.
`--ui DIR` takes a page that is already built, and `--service deepgram|gemini|elevenlabs`
picks the service (Deepgram without it). `--natural-voice DIR` has the person speak every
line in a natural voice, Tako's own on this computer, whose files (about 205 MB) are
downloaded to DIR when they are not there yet. Use it to check a talk-over against
a real service, which may not take the robot voice for a person speaking.

The settings of the call, each saved as the page would save it. Against the stand-in the
run also checks that the service was sent them:

- `--answering-model ID`: the answering model. The printout says which one the call asks for,
  and the service's list when the picked one is not in it.
- `--voice-model ID`: the voice model (ElevenLabs only).
- `--pause patient|normal|eager`: the pause before it answers.
- `--words "Nguyễn, Tako"`: the words to know, with commas between them.
- `--refused`: the picked model is expected to be refused, and the stand-in refuses it. The run
  passes when the refusal names that model, and prints what the person is told, what the server
  answered and, for a refusal over the call's own connection, the service's own words.

`--probe` holds one short call with every answering model the service's list offers, one
after another and without a page: the person says one line that asks for work, and the call
ends three seconds after it reached the bot, or when the service refused. It prints one line
for each model: `worked`, `refused` with the service's code and words, or `no hand-over` when
the bot was asked for nothing within 20 seconds. The stand-in refuses the last model of its
list, so both can be seen. A model that a real service refuses, or that hands nothing over there,
goes with the date and what was seen into `FAIL_CALLS` in
`apps/server/voice/<service>-models.ts` and is offered no more.

```sh
node --experimental-strip-types scripts/voice-sound-check.ts
```

Holds one short call per situation, all at once, in under a minute: relayed sound that is
muted and loses its permission; direct sound against the far end of a real WebRTC
connection in the page (`scripts/testing/direct-service-stand-in.ts`), which measures what
reaches it; a refused microphone; one that is unplugged and plugged in again (needs
`pulseaudio`, so Linux only); and the voice on this computer, before and, with
`--models DIR`, after its download. Words after the options pick situations by name.

## One call through the real service

```sh
TAKO_VOICE_REAL_KEY=… node --experimental-strip-types scripts/voice-call-check.ts --real --service gemini
```

The same call and the same printout, billed to that key; the setting has this one name for
every service. The bot is still a stand-in. The printout holds neither the key nor a word
that was said, and ends with the seconds the call was connected and how often the key's text
is in what the run wrote; more than 0 fails it. For ElevenLabs the run makes Tako's agent in
the account and removes it after the call. It makes no call when the account already has an
agent named Tako, and fails with the agent's id when one is left.
`TAKO_VOICE_TRACE=FILE` writes the same list of the service's messages in any Tako server.

## By hand

```sh
# terminal 1: a server and a page
node --experimental-strip-types scripts/control-tako.ts ui launch
```

Without a key, pressing the call button says nothing is set up, with a way to the keys. With
`TAKO_DEEPGRAM_AGENT_URL` and `TAKO_DEEPGRAM_API` naming a stand-in on 127.0.0.1,
`TAKO_DEEPGRAM_API_KEY` reaches the fixture too, and only then.

## What a call leaves

- A job handed over on it, and what the bot said on it, carries `via: "call"` and its `callId`, whether it began a
  turn, joined a running one, waited in the queue or answered a question. The chat
  does not show it.
- One `kind: "call"` row, with its length, when it went live; none when it never did.
  With generated titles on, the bot's engine names it from what was asked, in that language.
- The row is never part of the bot's context.

## Boundaries

- A tone is not a voice and loud is not speech: how well a service hears, when it
  decides someone finished, and echo from loudspeakers need a real call.
- Only Deepgram's stand-in was checked against the real service; the others follow the
  services' docs as read on 2026-12-25.
- The page is Chrome, not the packaged app.
