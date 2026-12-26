export type Asks = "never" | "checked" | "card" | "person";
export type Stays = "nothing" | "grey text" | "bar" | "in full";

export interface KindRow {
  what: string;
  asks: Asks;
  stays: Stays;
  staysIfAsked?: Stays;
}

export const ACTION_KINDS = {
  "look": { what: "Read, search or list", asks: "never", stays: "nothing" },
  "command": { what: "Run a command on the engine's own computer", asks: "checked", stays: "nothing", staysIfAsked: "grey text" },
  "file-change": { what: "Change a file with the engine's own tools", asks: "checked", stays: "nothing", staysIfAsked: "grey text" },
  "added-tool": { what: "Use a tool from a server the person added, or one Tako doesn't know", asks: "checked", stays: "nothing", staysIfAsked: "grey text" },
  "app-change": { what: "Change something in a connected app", asks: "checked", stays: "nothing", staysIfAsked: "grey text" },
  "app-send": { what: "Send or share from a connected app, with no draft to review", asks: "checked", stays: "bar" },
  "app-delete": { what: "Delete something in a connected app", asks: "checked", stays: "bar" },
  "message": { what: "Send an email, a message or a post to someone", asks: "card", stays: "bar" },
  "buy": { what: "Buy, pay or book", asks: "card", stays: "bar" },
  "browser-move": { what: "Open, read or fill in a web page", asks: "never", stays: "nothing" },
  "browser-commit": { what: "Press, upload or submit on a web page", asks: "checked", stays: "nothing", staysIfAsked: "grey text" },
  "use-computer": { what: "Start using one of the person's computers", asks: "card", stays: "grey text" },
  "computer-move": { what: "Look at a computer's screen, move about or type on it", asks: "never", stays: "nothing" },
  "computer-commit": { what: "Press something on a computer's screen", asks: "checked", stays: "nothing", staysIfAsked: "grey text" },
  "remote-command": { what: "Run a command on another computer", asks: "checked", stays: "nothing", staysIfAsked: "grey text" },
  "start-work": { what: "Start longer work or a helper", asks: "checked", stays: "in full" },
  "other-device": { what: "Put a bot, or a chat's work, on another device", asks: "checked", stays: "grey text" },
  "message-bot": { what: "Message or steer another bot or thread", asks: "never", stays: "grey text" },
  "own-work": { what: "Make or change a routine, a skill or a bot's instructions", asks: "checked", stays: "grey text" },
  "own-memory": { what: "Save or change what a bot remembers", asks: "never", stays: "grey text" },
  "small-change": { what: "Change a harmless setting, tidy up, or stop something", asks: "never", stays: "grey text" },
  "access-setting": { what: "Change what a bot may use, reach or do by itself", asks: "checked", stays: "grey text" },
  "connection": { what: "Connect or disconnect an account, a device, or a way in from outside", asks: "checked", stays: "grey text" },
  "app-upkeep": { what: "Install, restart or set up something the whole app or a computer runs on", asks: "checked", stays: "grey text" },
  "spending": { what: "Change a spending limit, or start something that costs money by the hour or the call", asks: "checked", stays: "grey text" },
  "bring-in": { what: "Bring in instructions, memory or bots written somewhere else", asks: "checked", stays: "grey text" },
  "make-bot": { what: "Make a bot, or change who it is", asks: "checked", stays: "grey text" },
  "delete-bot": { what: "Delete a bot", asks: "checked", stays: "bar" },
  "delete-data": { what: "Delete chats, files, memory, keys or other data", asks: "checked", stays: "bar" },
  "permission-rule": { what: "Propose to change what a bot has to ask about", asks: "card", stays: "grey text" },
  "use-login": { what: "Use a saved login or key", asks: "checked", stays: "nothing", staysIfAsked: "grey text" },
  "script-list": { what: "Do a script's list of final steps, on one card", asks: "card", stays: "bar" },
  "permission-choice": { what: "Answer an approval card, or change a permission only the person sets", asks: "person", stays: "grey text" },
  "connect-app": { what: "Connect an app with the person's own sign-in, key or password", asks: "person", stays: "grey text" },
  "type-secret": { what: "Type a key, password or login", asks: "person", stays: "bar" },
  "do-yourself": { what: "Sign in on a page, pass a robot check, or take over a screen", asks: "person", stays: "bar" },
  "your-words": { what: "Write a message, or answer a bot's question", asks: "person", stays: "in full" },
  "job-offer": { what: "Start or skip a job a bot offers", asks: "person", stays: "in full" },
  "suggested-routine": { what: "Add or dismiss a routine a bot suggests", asks: "person", stays: "grey text" },
  "found": { what: "Show things a bot found", asks: "never", stays: "in full" },
  "bot-card": { what: "Show a card, chart or small app a bot built", asks: "never", stays: "in full" },
  "file": { what: "Make or change a file, picture or document", asks: "never", stays: "in full" },
  "design": { what: "Draw a design", asks: "never", stays: "in full" },
  "call": { what: "Talk with the person on a call", asks: "never", stays: "grey text" },
  "app-note": { what: "Tell of a wait, an error or a switch of AI", asks: "never", stays: "grey text" },
  "words": { what: "Say something to the person, or react", asks: "never", stays: "in full" },
} as const satisfies Record<string, KindRow>;

export type ActionKind = keyof typeof ACTION_KINDS;
export type PersonKind = { [Kind in ActionKind]: (typeof ACTION_KINDS)[Kind]["asks"] extends "person" ? Kind : never }[ActionKind];
export type BotKind = Exclude<ActionKind, PersonKind>;
