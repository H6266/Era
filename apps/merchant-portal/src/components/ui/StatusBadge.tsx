import type { ReactNode } from "react";

export type StatusTone = "success" | "warning" | "error" | "neutral";

const toneByStatus: Record<string, StatusTone> = {
  active: "success",
  completed: "success",
  delivered: "success",
  settled: "success",
  paid: "success",
  refunded: "success",
  accepted: "success",
  won: "success",
  captured: "success",
  matched: "success",
  pending: "warning",
  pending_evidence: "warning",
  processing: "warning",
  authorized: "warning",
  unknown: "warning",
  paused: "neutral",
  cancelled: "neutral",
  expired: "neutral",
  failed: "error",
  dead: "error",
  revoked: "error",
  mismatched: "error",
  lost: "error"
};

export function StatusBadge({ status, children }: { status: string; children?: ReactNode }) {
  const normalized = status.toLowerCase().replaceAll("_", " ");
  const tone = toneByStatus[status.toLowerCase()] ?? "neutral";
  return (
    <span className={`era-status era-status-${tone}`} aria-label={`Status: ${normalized}`}>
      <span className="era-status-dot" aria-hidden="true" />
      {children ?? normalized}
    </span>
  );
}
