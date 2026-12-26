import { startFakeOpenAiLive, type FakeLiveSession, type FakeOpenAiLive } from "../../testing/fake-openai-live.ts";
import { ON_IT, STAND_IN_KEYS, StandInCall, type Message, type StandIn } from "./call.ts";

const LONGEST_APPEND_BYTES = 500;
const MS_PER_WORD = 300;

/** Speaks the messages of GPT-Live's sideband (https://developers.openai.com/api/docs/guides/live-conversations, read 2026-12-25). */
export class OpenAiStandInCall extends StandInCall {
  readonly session: FakeLiveSession;
  private timeMs = 0;
  private saidToMs = 0;
  private wordsToSay: string[] = [];

  constructor(session: FakeLiveSession, fake: FakeOpenAiLive) {
    super({
      send: (data) => fake.emit(session.id, JSON.parse(String(data)) as Message),
      drop: () => fake.dropSideband(session.id),
      get closed() { return !session.attached || session.closed; },
    });
    this.session = session;
    this.openingInstructions = JSON.stringify(session.body);
  }

  giveUp(): void {
    this.tell({ type: "session.closed", reason: "content", usage: { seconds: 7 } });
  }

  echo(words: string, aheadMs = 0): void {
    this.tell({ type: "session.input_transcript.delta", delta: words, start_ms: this.timeMs + aheadMs, end_ms: this.timeMs + aheadMs + 200 });
  }

  protected override hush(): void {
    super.hush();
    this.wordsToSay = [];
  }

  protected personBegan(): void {
    this.timeMs += 2_000;
  }

  protected personSaid(words: string): void {
    for (const delta of words.split(/(?= )/)) this.tell({ type: "session.input_transcript.delta", delta, start_ms: this.timeMs, end_ms: this.timeMs += 200 });
  }

  protected asks(id: string, name: string): void {
    if (name !== "delegate") return;
    this.tell({ type: "session.delegation.created", offset_ms: this.timeMs, delegation: { id, type: "delegation", target: "client" } });
    this.say(ON_IT);
  }

  protected voiceBegan(): void {
    this.saidToMs = this.timeMs;
  }

  protected voiceSounds(pcm: Buffer): void {
    this.timeMs += pcm.length / 48;
    while (this.wordsToSay.length && this.saidToMs < this.timeMs) this.sayWord();
  }

  protected voiceSaid(sentence: string): void {
    this.wordsToSay.push(...sentence.split(" "));
  }

  protected voiceEnded(): void {
    while (this.wordsToSay.length) this.sayWord();
    this.timeMs = Math.max(this.timeMs, this.saidToMs);
  }

  private sayWord(): void {
    this.tell({ type: "session.output_transcript.delta", delta: `${this.wordsToSay.shift()} `, start_ms: this.saidToMs, end_ms: this.saidToMs += MS_PER_WORD });
  }

  protected take({ type, content }: Message): void {
    if (typeof content === "string" && Buffer.byteLength(content) > LONGEST_APPEND_BYTES) return this.tell({ type: "error", error: { code: "string_above_max_length" } });
    const wantsAReply = type === "session.commentary.append" || content?.startsWith("Reply aloud now");
    if (!wantsAReply && type === "session.thinking.append") this.toldQuietly.push(content);
    if (!wantsAReply) return;
    this.askedToSay.push(content);
    this.say("Here is what came back.");
  }
}

export async function startOpenAiStandIn(): Promise<StandIn<OpenAiStandInCall> & { fake: FakeOpenAiLive }> {
  const calls: OpenAiStandInCall[] = [], waiting: Array<(call: OpenAiStandInCall) => void> = [];
  const listedButRefused = new Set<string>();
  let refusal: number | null = null;
  const callOf = (session: FakeLiveSession) => calls.find((call) => call.session === session);
  const fake = await startFakeOpenAiLive({
    models: ["gpt-live-1.2", "gpt-6.3"],
    holdsCallsWith: (model) => /^gpt-live-1(\.[12])?$/.test(model) && !listedButRefused.has(model),
    refusalStatusFor: (key) => key === STAND_IN_KEYS.good ? refusal : key === STAND_IN_KEYS.empty ? 402 : 401,
    onAttach: (session) => {
      const call = new OpenAiStandInCall(session, fake);
      calls.push(call);
      waiting.shift()?.(call);
    },
    onCommand: (session, command) => callOf(session)?.receive(command),
    onDetach: (session) => callOf(session)?.ended(),
  });
  return {
    fake, listedButRefused,
    env: { TAKO_OPENAI_LIVE_URL: fake.url },
    calls,
    answerGoodKeyWith: (status) => { refusal = status; },
    nextCall: () => new Promise((resolve) => waiting.push(resolve)),
    stop: () => fake.stop(),
  };
}
