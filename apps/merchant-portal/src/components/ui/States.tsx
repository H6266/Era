import { AlertCircle, Inbox } from "lucide-react";

export function LoadingState({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="era-state era-loading" role="status" aria-live="polite">
      <span className="era-skeleton-line" />
      <span className="era-skeleton-line era-skeleton-short" />
      <span className="era-state-label">{label}</span>
    </div>
  );
}

export function EmptyState({ title, description }: { title: string; description: string }) {
  return (
    <div className="era-state" role="status">
      <span className="era-state-icon"><Inbox size={20} aria-hidden="true" /></span>
      <strong>{title}</strong>
      <p>{description}</p>
    </div>
  );
}

export function ErrorState({ title = "ERA could not load this information", message }: { title?: string; message: string }) {
  return (
    <div className="era-state era-state-error" role="alert">
      <span className="era-state-icon"><AlertCircle size={20} aria-hidden="true" /></span>
      <strong>{title}</strong>
      <p>{message}</p>
    </div>
  );
}
