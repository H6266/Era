import type { ReactNode } from "react";

export function PageHeader({
  eyebrow,
  title,
  description,
  actions
}: {
  eyebrow: string;
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="era-page-header">
      <div>
        <p className="era-eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        {description && <p className="era-page-description">{description}</p>}
      </div>
      {actions && <div className="era-page-actions">{actions}</div>}
    </header>
  );
}
