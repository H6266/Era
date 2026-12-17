import type { ButtonHTMLAttributes, ReactNode } from "react";

export function Button({
  variant = "primary",
  children,
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger";
  children: ReactNode;
}) {
  return <button className={`era-button era-button-${variant} ${className}`} {...props}>{children}</button>;
}
