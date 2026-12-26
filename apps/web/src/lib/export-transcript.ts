import type { Message } from "@/state/store";
import { titledFileName } from "../../../../packages/shared/file-name";
import { splitTranscriptAttachments } from "./composer-attachments";
import { saidOnACall } from "./hidden-chat-line";

export interface ExportTranscriptOptions {
  title: string;
  messages: readonly Message[];
  botName?: string;
  exportedAt?: Date;
}

function formatExportDate(date: Date): string {
  return date.toLocaleString("en-US", {
    dateStyle: "long",
    timeStyle: "short",
  });
}

function formatMessageTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
}

function markdownLabel(value: string): string {
  return value.replace(/[\r\n]+/g, " ").replace(/[\\`*_[\]<>]/g, "\\$&");
}

function inlineCode(value: string): string {
  let delimiter = "`";
  for (const match of value.matchAll(/`+/g)) {
    if (match[0].length >= delimiter.length) delimiter = "`".repeat(match[0].length + 1);
  }
  const text = value.replace(/[\r\n]+/g, " ");
  const padding = /^[` ]|[` ]$/.test(text) ? " " : "";
  return `${delimiter}${padding}${text}${padding}${delimiter}`;
}

export function formatTranscriptMarkdown(options: ExportTranscriptOptions): string {
  const {
    title,
    messages,
    botName,
    exportedAt = new Date(),
  } = options;

  const headerTitle = `# Thread with ${markdownLabel(title)}`;
  const lines: string[] = [
    headerTitle,
    `_Exported on ${formatExportDate(exportedAt)}_`,
    "",
    "---",
  ];

  if (messages.length === 0) {
    lines.push("", "_No messages in this conversation yet._");
    return lines.join("\n");
  }

  for (const message of messages) {
    if (message.kind === "digest" || saidOnACall(message)) continue;
    const isUser = message.role === "user";
    const author = isUser ? "User" : message.from?.name || botName || "Assistant";
    const time = formatMessageTime(message.at);

    const messageLines: string[] = [];

    const userContent = isUser ? splitTranscriptAttachments(message.text ?? "", false, false) : null;
    const text = userContent?.display ?? message.text;
    if (text?.trim()) {
      messageLines.push(text);
    }

    // Export display names, never private storage paths or actionable image URLs.
    for (const attachment of [...(userContent?.images ?? []), ...(userContent?.files ?? [])]) {
      messageLines.push(`📎 _Attachment:_ ${inlineCode(attachment.name)}`);
    }
    for (const att of message.attachments ?? []) {
      messageLines.push(`📎 _Attachment:_ ${inlineCode(att.kind === "file" ? att.name : att.path)}`);
    }

    if (message.card) {
      const cardLines = [`> 📋 **${markdownLabel(message.card.title)}**`];
      if (message.card.subtitle) {
        cardLines.push(`> ${markdownLabel(message.card.subtitle)}`);
      }
      if (message.card.options.length > 0) {
        cardLines.push(
          `> Options: ${message.card.options.map(inlineCode).join(", ")}`,
        );
      }
      const { answered, answeredText } = message.card;
      const picked = answeredText ?? (answered === "answer" || answered === "unavailable" ? undefined : answered);
      if (picked) cardLines.push(`> Selected: **${markdownLabel(picked)}**`);
      messageLines.push(cardLines.join("\n"));
    }

    if (message.kind === "activity" && message.tool) {
      const toolLabel = message.tool.spoken || message.tool.name;
      const statusIcon = message.tool.ok === false ? "❌" : "🔧";
      messageLines.push(`> ${statusIcon} _Used tool:_ ${inlineCode(toolLabel)}`);
    }

    if (message.kind === "screen" && (message.hasImage || message.png)) {
      messageLines.push("📷 _Screen capture (image not included in Markdown export)._");
    }

    if (messageLines.length > 0) {
      lines.push("");
      lines.push(`### **${markdownLabel(author)}** _(${time})_`);
      lines.push("");
      lines.push(messageLines.join("\n\n"));
      lines.push("");
      lines.push("---");
    }
  }

  return lines.join("\n");
}

export function transcriptFilename(title: string, date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return titledFileName(title, ` transcript ${year}-${month}-${day}.md`, "conversation");
}

export function downloadMarkdownTranscript(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
