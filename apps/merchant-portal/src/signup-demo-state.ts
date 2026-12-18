import { useEffect, useState } from "react";
import { z } from "zod";

const STORAGE_KEY = "era.signup-demo.requests.v1";
const CHANGE_EVENT = "era-signup-demo-updated";

const requestSchema = z.object({
  id: z.string(),
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().email().max(254).regex(
    /@example\.test$/i,
    "Use a fictional @example.test email address.",
  ),
  merchant: z.enum(["Northstar Goods", "Fieldnote Studio"]),
  status: z.enum(["pending", "approved", "rejected"]),
  role: z.enum(["owner", "admin", "developer", "finance", "viewer"]).optional(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
});

export type SignupDemoRequest = z.infer<typeof requestSchema>;

function readRequests(): SignupDemoRequest[] {
  const saved = window.localStorage.getItem(STORAGE_KEY);
  if (!saved) return [];
  return z.array(requestSchema).parse(JSON.parse(saved));
}

function publishRequests(requests: SignupDemoRequest[]) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(requests));
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function useSignupDemoRequests(): SignupDemoRequest[] {
  const [requests, setRequests] = useState(readRequests);

  useEffect(() => {
    const sync = () => setRequests(readRequests());
    window.addEventListener(CHANGE_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  return requests;
}

export function submitSignupDemoRequest(input: {
  name: string;
  email: string;
  merchant: string;
}): SignupDemoRequest {
  const request = requestSchema.parse({
    ...input,
    id: `req_demo_${crypto.randomUUID()}`,
    status: "pending",
    createdAt: new Date().toISOString(),
    decidedAt: null,
  });
  publishRequests([...readRequests(), request]);
  return request;
}

export function decideSignupDemoRequest(
  id: string,
  decision: "approved" | "rejected",
): SignupDemoRequest | undefined {
  const requests = readRequests();
  const existing = requests.find((request) => request.id === id);
  if (!existing || existing.status !== "pending") return undefined;
  const updated = {
    ...existing,
    status: decision,
    ...(decision === "approved" ? { role: "viewer" as const } : {}),
    decidedAt: new Date().toISOString(),
  } satisfies SignupDemoRequest;
  publishRequests(requests.map((request) => request.id === id ? updated : request));
  return updated;
}

export function resetSignupDemoRequests() {
  window.localStorage.removeItem(STORAGE_KEY);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}
