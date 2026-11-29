export const REUNION_DISMISSED_KEY: string;
export interface ReunionItem { kind: "knowledge" | "insight" | "journal"; id: string; title: string; body: string; href: string | null; reason: string; similarity: number }
export function reunionVisible(payload: { today?: string; item?: ReunionItem | null } | null | undefined, dismissedOn: string | null): boolean;
export function reunionInboxText(item: ReunionItem): string;
export function renderReunionBody(item: ReunionItem): string;
