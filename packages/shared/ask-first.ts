export const RUN_COMMAND_TOOL = "run_command";
export const DEVICE_THREAD_CARD = "device_thread";
export const TAKO_SETTINGS_CARD = "tako_settings";
export const TAKO_ACTION_CARD = "tako_action_card";
export const SCRIPT_LIST_CARD = "script_list";

export const APP_SETTINGS_TITLE = "app";

export const ASK_FIRST_CARDS = [RUN_COMMAND_TOOL, DEVICE_THREAD_CARD, TAKO_SETTINGS_CARD, TAKO_ACTION_CARD] as const;
export type AskFirstCard = typeof ASK_FIRST_CARDS[number];
