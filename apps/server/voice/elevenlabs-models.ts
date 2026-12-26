import { CallRefused, type ModelShelf } from "./contract.ts";
import { datedShelf, everyPage, liveShelf } from "./models.ts";

type Listed = { llms?: Array<{ llm: string; supports_image_input?: boolean; is_checkpoint: boolean; deprecation_info?: { is_deprecated: boolean } | null }> };

const THE_PERSONS_OWN_SERVER = "custom-llm";
const readable = (id: string): string => id.replace(/(\d)-(?=\d+(?:-|$))/g, "$1.").replaceAll("-", " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase()).replace(/^Gpt /, "GPT-").replace(/^Glm /, "GLM ");

export const ELEVENLABS_ANSWERS_WITH = { id: "glm-52", name: "GLM 5.2" };

async function listed(apiUrl: string, key: string, signal: AbortSignal): Promise<NonNullable<Listed["llms"]>> {
  const [answer] = await everyPage<Listed>(`${apiUrl}/convai/llm/list`, { "xi-api-key": key }, signal, () => undefined);
  if (!answer?.llms) throw new CallRefused("service", "no list in the answer");
  return answer.llms;
}

export const seesPictures = async (apiUrl: string, key: string, model: string | undefined, signal: AbortSignal): Promise<boolean> =>
  (await listed(apiUrl, key, signal)).some(({ llm, supports_image_input: sees }) => llm === model && sees === true);

export const elevenLabsAnswering = (apiUrl: string): ModelShelf => liveShelf(ELEVENLABS_ANSWERS_WITH, async (key, signal) => {
  return (await listed(apiUrl, key, signal)).filter(({ llm, is_checkpoint, deprecation_info: old }) => llm !== THE_PERSONS_OWN_SERVER && !is_checkpoint && !old?.is_deprecated).map(({ llm }) => ({ id: llm, name: readable(llm) }));
});

/** The two a call was held with (seen 2026-12-26). The schema also lists the Flash, Turbo and Multilingual ones, which close a call at once, and `eleven_v4`, not tried. */
export const ELEVENLABS_VOICE = datedShelf(
  { id: "eleven_v4_turbo", name: "Eleven v4 Turbo" },
  { id: "eleven_v3_conversational", name: "Eleven v3 Conversational" },
);

/** elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime, read 2026-12-26. */
export const ELEVENLABS_HEARING = datedShelf(
  { id: "scribe_v2_realtime", name: "Scribe v2 Realtime" },
  { id: "scribe_v3_live", name: "Scribe v3 Live" },
);
