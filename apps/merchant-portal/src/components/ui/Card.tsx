import type { HTMLAttributes, ReactNode } from "react";

export function Card({
  children,
  className = "",
  ...props
}: HTMLAttributes<HTMLElement> & { children: ReactNode }) {
  return <section className={`era-card ${className}`} {...props}>{children}</section>;
}

export function CardHeader({
  title,
  description,
  actions
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="era-card-header">
      <div><h2>{title}</h2>{description && <p>{description}</p>}</div>
      {actions && <div className="era-card-actions">{actions}</div>}
    </header>
  );
}
