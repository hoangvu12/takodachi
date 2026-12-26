import type { AskQuestion } from "../../../../../packages/shared/ask-question";
import type { InboxRow } from "../../../../../packages/shared/inbox";
import { personWait, type PersonWaitKind } from "../../../../../packages/shared/person-wait";
import type { Message } from "@/state/store";
import { t } from "@/lib/i18n";
import { scriptListLine } from "@/lib/script-list";
import { cardQuestions } from "../QuestionCard";
import { senderLabel, subjectOf } from "./inbox-view";

export type InboxAnswerKind = PersonWaitKind | "reply" | "none";

export const asMessage = (row: InboxRow): Message => ({
  id: row.id, role: "bot", kind: row.secret ? "secret" : row.signIn ? "signin" : row.connector ? "connector" : "options", text: row.text, at: row.at,
  ...(row.card ? { card: row.card } : {}), ...(row.secret ? { secret: row.secret } : {}), ...(row.signIn ? { signIn: row.signIn } : {}),
  ...(row.connector ? { connector: row.connector } : {}),
} as Message);

export function answerKindOf(row: InboxRow): InboxAnswerKind {
  if (row.tab === "done") return "none";
  if (row.kind === "ask") {
    const wait = personWait(asMessage(row));
    if (wait) return wait.kind;
  }
  return row.tab === "info" && row.replies === true ? "reply" : "none";
}

const RECOMMENDED = /\s*[([]\s*recommended\s*[)\]]\s*$/i;

export function recommendedOf(label: string): { label: string; recommended: boolean } {
  const bare = label.replace(RECOMMENDED, "");
  return bare && bare !== label ? { label: bare, recommended: true } : { label, recommended: false };
}

export function singleQuestion(row: InboxRow): AskQuestion | null {
  if (!row.card) return null;
  const questions = cardQuestions(row.card);
  return questions.length === 1 ? questions[0]! : null;
}

export function choicesLine(row: InboxRow): string | null {
  if (answerKindOf(row) !== "question") return null;
  const question = singleQuestion(row);
  if (!question?.options.length) return null;
  return question.options.map((option) => {
    const { label, recommended } = recommendedOf(option.label);
    return recommended ? `${label} ${t("inbox.recommendedInline")}` : label;
  }).join(" / ");
}

const firstLine = (text: string) => text.split("\n").map((line) => line.replace(/^[#>*\-\s]+/, "").trim()).find(Boolean) ?? "";

export function headlineOf(row: InboxRow): string {
  if (row.secret) return row.secret.label;
  if (row.signIn) return t("inbox.headline.signIn", { site: row.signIn.site });
  if (row.connector) return t("inbox.headline.connect", { app: row.connector.label });
  if (row.kind === "ask") {
    const question = row.card && !row.card.tool ? singleQuestion(row) : null;
    if (question) return question.header ?? firstLine(question.question);
    if (row.card?.questionRequest) return row.card.questionRequest.questions[0]?.header ?? subjectOf(row);
    if (row.card?.settingsChange) return row.card.title;
    if (row.card?.scriptList) return scriptListLine(row.card.scriptList, row.from.name);
    return firstLine(row.card?.subtitle || row.card?.title || row.text) || subjectOf(row);
  }
  return firstLine(row.text) || subjectOf(row);
}

export function snippetOf(row: InboxRow): string | null {
  const text = row.text.replace(/\s+/g, " ").trim();
  const headline = headlineOf(row);
  if (!text || text === headline) return null;
  return text.startsWith(headline) ? text.slice(headline.length).trim() || null : text;
}

export function matchesSearch(row: InboxRow, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [senderLabel(row), row.origin.title, headlineOf(row), row.text, choicesLine(row) ?? ""].join(" ").toLowerCase();
  return words.every((word) => hay.includes(word));
}

export function nextAfter(ids: readonly string[], id: string): string | null {
  const at = ids.indexOf(id);
  const rest = ids.filter((one) => one !== id);
  if (!rest.length) return null;
  if (at < 0) return rest[0]!;
  return rest[at] ?? rest[at - 1]!;
}
