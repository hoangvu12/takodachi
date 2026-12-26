export interface ScriptListItem {
  title: string;
  text: string;
  state?: "running" | "done" | "failed" | "unknown";
  error?: string;
}

export interface ScriptListCardField {
  scriptList?: { items: ScriptListItem[] };
}
