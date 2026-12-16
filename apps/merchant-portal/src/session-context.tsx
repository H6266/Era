import { createContext, useContext } from "react";
import type { PortalSession } from "./api";

export const SessionContext = createContext<PortalSession | null>(null);

export function usePortalSession(): PortalSession {
  const session = useContext(SessionContext);
  if (!session) throw new Error("Portal session is not available");
  return session;
}
