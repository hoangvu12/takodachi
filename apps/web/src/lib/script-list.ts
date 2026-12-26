import type { ScriptListCardField } from "../../../../packages/shared/script-list";
import type { OptionCardData } from "@/state/store";
import { t } from "./i18n";
import { lowerFirst } from "./lower-first";

export const waitsAsEmail = (card: Pick<OptionCardData, "waits" | "scriptList"> | undefined): boolean => card?.waits === true && !card.scriptList;

export const scriptListLine = ({ items }: NonNullable<ScriptListCardField["scriptList"]>, name: string): string =>
  items.length === 1 ? t("approval.takoAction.line", { name, action: lowerFirst(items[0]!.title) }) : t("scriptList.line", { name, count: items.length });
