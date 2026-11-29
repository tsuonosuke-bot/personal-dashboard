export interface CoachAction { id: number; content: string; status: string; dueOn: string | null; sortOrder: number | null; completedAt: string | null; updatedAt: string; milestoneId?: number | null; startOn?: string | null }
export interface CoachMilestone { id: number; title: string; status: "open" | "done"; dueOn: string | null; sortOrder: number; completedAt: string | null; updatedAt: string }
export interface CoachProject { id: number; title: string; outcome: string; kind?: "achieve" | "accumulate"; why?: string | null; targetOn: string | null; stale?: boolean; updatedAt: string; theme?: string | null; actions: CoachAction[]; milestones: CoachMilestone[] }
export interface CoachCheckin { id: number; checkedOn: string; summary: string; decisions: string | null }
export function weekActions(project: CoachProject): CoachAction[];
export function recentMoves(project: CoachProject, limit?: number): Array<{ at: string; label: string; kind: string }>;
export function completionPlan(project: CoachProject, action: CoachAction): { kind: "complete" } | { kind: "advance"; nextActionId: number } | { kind: "ask" };
export function renderProjectRow(project: CoachProject, today: string): string;
export interface CoachMetric { id: number; metric: string; label: string; weeks: Array<{ weekStart: string; value: number | null; samples: number | null }> }
export interface CoachRelated { kind: string; id: string; title: string; similarity: number; href: string | null }
export interface CoachInsights { metrics: CoachMetric[]; related: CoachRelated[] }
export function renderProjectDetail(project: CoachProject, checkins: CoachCheckin[] | null, today: string, insights?: CoachInsights | null): string;
export function renderMetrics(metrics: CoachMetric[]): string;
export function renderRelated(related: CoachRelated[]): string;
