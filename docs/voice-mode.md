# Voice in Tako

Tako has two kinds of voice calls. In both the bot stays the brain: the voice talks,
the bot works.

| Kind | Needs | Hears and speaks through |
| --- | --- | --- |
| Voice service call | A key for the service | The service (Deepgram, Google Gemini, ElevenLabs, OpenAI or Grok), both at once |
| Built-in voice call | Nothing | Models on the home computer ([verification/voice-calls.md](verification/voice-calls.md)) |

The call button in the message box opens the one the person chose in Settings, under
Voice. A build made with `VITE_TAKO_VOICE_CALL=0` has no call button.

## Calls through a voice service

```
page                                   home server                        service
apps/web/src/lib/call/                 apps/server/voice/
  press.ts   the one way to call         controller.ts  one call at a time
  link.ts    what the screen reads       registry.ts    the services
  relay.ts   microphone up, voice down   contract.ts    what a service is
  player.ts  plays, and counts           deepgram.ts, gemini.ts,           WebSocket
             what was heard              elevenlabs.ts, openai.ts, xai.ts
                                         stand-in/      each one's pretend service
  direct.ts  sound straight to the service, over WebRTC
  turns.ts   the voice on the home computer, turn by turn
```

- **The page talks to the home server**, never with the key: sound goes both ways
  over `GET /api/voice/call/:id/sound`, as 16-bit mono PCM (the microphone at
  16 kHz, the voice at the service's rate) with JSON frames between
  (`packages/shared/voice-call.ts`). A service whose sound goes directly to the page
  gets the page's connection offer through the same start route. The page then tells
  who is talking from the loudness of both sides, and takes the words from the
  service's data channel. It holds the call's socket open as well, which is how the
  server knows it is there: any call ends 60 seconds after its page is gone. A lost
  direct connection cannot be joined again: Try again starts a new call.
- **The voice on the home computer** (`callService: "local"`) holds no call on the
  server: start answers "turns", and the page hears a turn, sends it to the chat and
  reads the answer out. It knows English only.
- **The microphone** is opened in one place (`call/microphone.ts`). Muting sends
  silence, never nothing. Refused and missing are told apart, at the start and when
  the microphone is unplugged or its permission taken away during a call.
- **One contract.** `apps/server/voice/contract.ts` says what a service can do.
  Nothing outside an adapter knows its messages. To add a service, write its
  adapter with its models, list it in `registry.ts`, and add its name and key to
  `packages/shared/voice-services.ts` and `settings.ts`. Then write its stand-in and
  add both to the list in `services.test.ts`: every service passes the same cases.
- **ElevenLabs holds calls only through an agent** in the person's account, and a
  saved key makes none. Either Tako makes a private one, keeps its ids and can remove
  exactly that one again, or the person picks one of their own, which is only ever
  read: it must be private, let a call set its voice and instructions, and have a
  client tool named `delegate` that waits for an answer. The routes are in
  `apps/server/routes/elevenlabs-agent.ts`.
- **The chosen language** goes to each service as that service writes it.
  `apps/server/voice/languages.ts` holds every service's published list; a language
  that is not on it is left for the service to detect. A call in a language the
  service has no voice for (Deepgram: Arabic and Thai), or the picked
  ElevenLabs agent is not set up for, is refused before anything is opened, and the
  start route names that `language` (`CallStartRefusal`). Grok and OpenAI name
  no language their voices cannot speak, and refuse none.
- **The models** a person can pick come from `GET /api/voice/services/:id/models/:use`,
  where the use is "answering" (it talks on a call), "voice" (it speaks for a call,
  ElevenLabs only) or "hearing" (dictation). Gemini's call models, Deepgram's answering
  and hearing models and ElevenLabs' answering models are read from the service with the
  saved key, and only those Tako's kind of call or dictation works with are offered. For
  the rest Tako keeps a dated list in the service's `*-models.ts` file (Grok's is in
  `xai.ts`), where a new model is one more line. Deepgram's two price groups are written
  by hand too. Nothing picked means the recommended model. A picked model that left the list gives way to the recommended one and the
  answer says `dropped`; one that is listed and still refused ends the call or the
  dictation with `refusedModel`. The pick stays saved in both cases. A call and a dictation
  never wait for a list: they go by the one last read with the same key, and read it again
  beside them for the next. The server reads the lists of saved picks when it starts. A
  pick no list has spoken for yet is sent as it is.
- **The pause before an answer and the words to know** are set once for all services.
  Each adapter turns them into its service's own settings, and
  `GET /api/voice/services` says under `acts` where they do something. The agent Tako
  made at ElevenLabs is changed to match, at the start of the next call. An agent of
  the person's own keeps its models, its pause and its words.
- **Handing over a job.** When the person says something that is for the bot, the
  service calls `delegate` with the job written out: what to do and what to come back
  with, in the person's language, with every limit they gave. The bot gets that and never
  the words as they were heard. GPT-Live hands over without a text, so the bot's own AI
  writes it from the call (`call-task.ts`); only when that fails do the heard words go.
  A text over 8000 characters is refused, never cut, and the voice is asked to say it
  more briefly. The voice goes on talking. A job goes to the bot while the call runs,
  0.7 seconds after the voice handed it over (`jobs-on-the-way.ts`), so that the last words
  of the sentence still count for a hang-up, a yes or no, or an answer. One that waits when
  the call ends goes at once, unless an approval is still open.
- **What the bot answers.** It says the result on the call with `send_message` and
  `to: "call"`, and posts in the chat only what was asked for there or what helps to see.
  Both the job and what was said on the call are kept with `via: "call"`, which no chat,
  preview, search or export shows. When the call is over or paused, the same send lands
  in the chat. What the bot sends to the call is said whole. An answer that comes only in the chat
  is told on the call as well, at a pause, shortened to at most two sentences for a service that reads lines word for word.
  An answer to an earlier request also arrives when it comes from a thread the bot
  works on in the background. An engine without `send_message` answers in the chat.
- **Typed during a call.** It goes to the bot like any message and to the voice
  (`CallLine.typedInChat`), which is told that the bot has it. The voice gets up to
  40,000 characters, OpenAI's in several appends, and the first two pictures where its
  service takes them on a running call: Gemini (JPEG and PNG) and ElevenLabs, when the
  agent's model takes pictures and the agent takes files. Of any other picture, and of a
  file, it is told that there is one. With reading typed replies off, the voice gets nothing.
- **After the call** the bot is woken once with a line no chat shows (`after-call.ts`):
  the call is over, and the last things the person said since the last job, at most six.
  A job that was still on its way goes first.
  It writes one short message when something is owed and otherwise ends in silence. It is
  not woken after a call on which the person said nothing.
- **Questions and approvals** are read out and answered by voice. A spoken yes or no
  for an approval must be clearly one, and is understood in English only. Words
  heard while the voice still sounds may be its echo and never count as consent.
- **What was said** is kept on the home computer beside the chat, shown to people
  only (`GET /api/voice/call/:id/words`), and deleted with the chat. The bot reads none
  of it, only the jobs and the last lines it is woken with.
- **Talking over the voice** silences the page at once. The page reports how many
  milliseconds came out of the speaker, and the voice's words are cut to match. For
  a cut while sound is still arriving the kept words are an estimate.
- **Trouble** has one reason each, and one button (`CallTrouble`): nothing set up,
  key refused, no connection, microphone refused or missing, allowance used up, the
  service failed, another call is running.

## Dictation

The page opens `GET /api/voice/dictation` and sends its microphone (16-bit mono PCM at
16 kHz) from that moment. The home server asks the picked service and answers with the
whole take so far, its fixed and its faint part (`packages/shared/voice-dictation.ts`).
`{"type":"finish"}` stops and brings the last words, closing the socket cancels, and a
take ends by itself after five minutes. The services are in
`apps/server/voice/dictation/registry.ts`: Deepgram, ElevenLabs, OpenAI and AssemblyAI
give words while the person speaks; Groq, Sarvam, Soniox, an own speech server and the
models on the home computer give them after each pause.

## Settings and limits

Settings are `voice: { callService, dictationService, language, models, pause, words }` in
`config.json`. `models` keeps one pick for each use of each service.
A bot keeps one voice per service (`voices`), so going to another service and back
keeps each choice. Before anyone picks a service, the first one with a key (and, for
ElevenLabs, an agent) is used.

Limits: the microphone needs a secure page, so a linked desktop at a plain `http://`
address has none. The phone app's page holds the same calls and shows them on its
message box, as the desktop does.

## Reading aloud

The page asks the home server for sound and the home server holds the key.
`GET /api/config` only says whether a key is saved (`configured`) and whether a voice
is chosen too (`ready`). Speaking without either answers 409: not being set up is not
a service failure.

Bots write for a screen: code, paths, tables, links. `apps/server/tts/speech-text.ts`
says the prose, names the rest and drops the syntax. It splits a reply into
utterances: one request, one clip, and the page fetches the next while one plays.

## Known gaps

- No spend meter. Voice services bill by time or by character.
- No voice service call has been held with a real service, a real microphone and
  loudspeakers yet.
