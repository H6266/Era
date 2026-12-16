import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, Plus, RotateCw, Shield, Trash2, Webhook } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { portalApi, type WebhookEndpoint } from "../../api";
import { usePortalSession } from "../../session-context";

const webhookEvents = [
  "payment.authorized",
  "payment.captured",
  "payment.failed",
  "payment.refunded",
  "payment.verified",
  "payment.updated",
  "payment.terminal",
  "settlement.scheduled",
  "transfer.completed",
  "chargeback.created",
  "chargeback.contested",
  "chargeback.accepted",
  "chargeback.resolved",
  "reconciliation.queued",
  "reconciliation.mismatched"
] as const;

const webhookSchema = z.object({
  url: z.string().trim().url("Enter a valid HTTPS endpoint URL").refine(
    (value) => new URL(value).protocol === "https:",
    "Webhook endpoints must use HTTPS"
  ),
  secret: z.string().min(16, "Use a signing secret of at least 16 characters"),
  events: z.array(z.enum(webhookEvents)).min(1, "Select at least one event")
});
type WebhookFormValues = z.infer<typeof webhookSchema>;

function formatDate(value: string | null): string {
  if (!value) return "Not scheduled";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unavailable"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export default function WebhooksPage() {
  const session = usePortalSession();
  const canWrite = session.scopes.includes("webhooks:write");
  const queryClient = useQueryClient();
  const [formOpen, setFormOpen] = useState(false);
  const [selectedEndpointId, setSelectedEndpointId] = useState<string | null>(null);
  const endpointsQuery = useQuery({ queryKey: ["webhooks"], queryFn: portalApi.getWebhooks });
  const selectedEndpoint = endpointsQuery.data?.find((endpoint) => endpoint.id === selectedEndpointId) ?? null;
  const deliveriesQuery = useQuery({
    queryKey: ["webhook-deliveries", selectedEndpointId],
    queryFn: () => portalApi.getWebhookDeliveries(selectedEndpointId!),
    enabled: Boolean(selectedEndpointId)
  });
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors }
  } = useForm<WebhookFormValues>({
    resolver: zodResolver(webhookSchema),
    defaultValues: { url: "", secret: "", events: [] }
  });

  const createMutation = useMutation({
    mutationFn: (values: WebhookFormValues) =>
      portalApi.createWebhook(
        { url: values.url.trim(), secret: values.secret, events: values.events },
        session.csrfToken
      ),
    onSuccess: async (endpoint) => {
      setSelectedEndpointId(endpoint.id);
      setFormOpen(false);
      reset();
      await queryClient.invalidateQueries({ queryKey: ["webhooks"] });
    }
  });
  const updateMutation = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) =>
      portalApi.updateWebhook(id, { active }, session.csrfToken),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["webhooks"] });
    }
  });
  const deleteMutation = useMutation({
    mutationFn: (endpoint: WebhookEndpoint) => portalApi.deleteWebhook(endpoint.id, session.csrfToken),
    onSuccess: async (_result, endpoint) => {
      if (selectedEndpointId === endpoint.id) setSelectedEndpointId(null);
      await queryClient.invalidateQueries({ queryKey: ["webhooks"] });
    }
  });
  const replayMutation = useMutation({
    mutationFn: (deliveryId: string) => portalApi.replayWebhook(deliveryId, session.csrfToken),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["webhook-deliveries", selectedEndpointId] });
    }
  });
  const operationError = createMutation.error ?? updateMutation.error ?? deleteMutation.error ?? replayMutation.error;

  return (
    <div className="page-wrap">
      <div className="eyebrow">DEVELOPER</div>
      <div className="feature-heading">
        <div>
          <h1>Webhooks</h1>
          <p className="page-subtitle">Configure event destinations and monitor real delivery attempts.</p>
        </div>
        {canWrite && <button className="button button-primary" onClick={() => setFormOpen((open) => !open)}>
          <Plus size={16} /> Add endpoint
        </button>}
      </div>

      <div className="notice notice-info key-security-note">
        <div className="notice-icon"><Shield size={17} /></div>
        <div><strong>Verify every incoming event</strong><p>Use your endpoint signing secret to validate ERA webhook signatures. Never expose the secret in client-side code or logs.</p></div>
      </div>

      {operationError && <div className="notice notice-error" role="alert">{operationError.message}</div>}

      {formOpen && canWrite && (
        <form className="form-panel" onSubmit={handleSubmit((values) => createMutation.mutate(values))}>
          <div className="form-panel-heading"><div><h2>New webhook endpoint</h2><p>ERA will deliver only the event types you select.</p></div></div>
          <label className="field-label" htmlFor="webhook-url">HTTPS endpoint URL</label>
          <input id="webhook-url" className="text-input" type="url" inputMode="url" placeholder="https://api.example.com/era/events" {...register("url")} />
          {errors.url && <span className="field-error">{errors.url.message}</span>}
          <label className="field-label field-label-spaced" htmlFor="webhook-secret">Signing secret</label>
          <input id="webhook-secret" className="text-input" type="password" autoComplete="new-password" maxLength={512} {...register("secret")} />
          {errors.secret && <span className="field-error">{errors.secret.message}</span>}
          <fieldset className="scope-fieldset">
            <legend>Events</legend>
            <div className="scope-grid webhook-event-grid">
              {webhookEvents.map((event) => (
                <label key={event} className="scope-option">
                  <input type="checkbox" value={event} {...register("events")} />
                  <span><strong>{event}</strong><small>ERA event</small></span>
                </label>
              ))}
            </div>
            {errors.events && <span className="field-error">{errors.events.message}</span>}
          </fieldset>
          <div className="form-actions"><span>Use HTTPS endpoints in production.</span><button className="button button-primary" type="submit" disabled={createMutation.isPending}>{createMutation.isPending ? "Creating…" : "Create endpoint"}</button></div>
        </form>
      )}

      <section className="data-card">
        <div className="data-card-heading"><div><h2>Configured endpoints</h2><p>Destination URLs and subscribed events for this merchant.</p></div><span className="count-badge">{endpointsQuery.data?.length ?? 0} endpoints</span></div>
        {endpointsQuery.isPending && <div className="table-state">Loading webhook endpoints…</div>}
        {endpointsQuery.isError && <div className="table-state table-error" role="alert">{endpointsQuery.error.message}</div>}
        {endpointsQuery.data && endpointsQuery.data.length === 0 && (
          <div className="empty-feature"><div className="empty-icon"><Webhook size={20} /></div><strong>No webhook endpoints</strong><p>Create an endpoint to receive selected ERA events.</p></div>
        )}
        {endpointsQuery.data && endpointsQuery.data.length > 0 && (
          <div className="endpoint-list">
            {endpointsQuery.data.map((endpoint) => (
              <article key={endpoint.id} className={`endpoint-row ${selectedEndpointId === endpoint.id ? "endpoint-row-selected" : ""}`}>
                <button className="endpoint-main" onClick={() => setSelectedEndpointId(endpoint.id)} aria-expanded={selectedEndpointId === endpoint.id}>
                  <span className="endpoint-icon"><Webhook size={17} /></span>
                  <span className="endpoint-info"><strong>{endpoint.url}</strong><small>{endpoint.events.length} event types · Updated {formatDate(endpoint.updatedAt)}</small></span>
                  <span className={`status-pill ${endpoint.active ? "status-active" : "status-paused"}`}>{endpoint.active ? "active" : "paused"}</span>
                </button>
                {canWrite && <div className="endpoint-actions">
                  <button className="text-action" disabled={updateMutation.isPending} onClick={() => updateMutation.mutate({ id: endpoint.id, active: !endpoint.active })}>{endpoint.active ? "Pause" : "Resume"}</button>
                  <button className="icon-button text-danger" aria-label={`Delete ${endpoint.url}`} disabled={deleteMutation.isPending} onClick={() => {
                    if (window.confirm(`Delete webhook endpoint ${endpoint.url}?`)) deleteMutation.mutate(endpoint);
                  }}><Trash2 size={15} /></button>
                </div>}
              </article>
            ))}
          </div>
        )}
      </section>

      {selectedEndpoint && (
        <section className="data-card delivery-card">
          <div className="data-card-heading"><div><h2>Delivery history</h2><p>{selectedEndpoint.url}</p></div><button className="text-action" onClick={() => void deliveriesQuery.refetch()}><RotateCw size={14} /> Refresh</button></div>
          {deliveriesQuery.isPending && <div className="table-state">Loading delivery history…</div>}
          {deliveriesQuery.isError && <div className="table-state table-error" role="alert">{deliveriesQuery.error.message}</div>}
          {deliveriesQuery.data && deliveriesQuery.data.length === 0 && <div className="table-state">No delivery attempts are recorded for this endpoint.</div>}
          {deliveriesQuery.data && deliveriesQuery.data.length > 0 && (
            <div className="responsive-table-wrap">
              <table className="data-table">
                <thead><tr><th>Event</th><th>Status</th><th>Attempts</th><th>Response</th><th>Created</th><th>Actions</th></tr></thead>
                <tbody>{deliveriesQuery.data.map((delivery) => (
                  <tr key={delivery.id}>
                    <td><strong>{delivery.eventType}</strong><small>{delivery.id.slice(0, 12)}{delivery.replayOfId ? " · replay" : ""}</small></td>
                    <td><span className={`status-pill status-${delivery.status}`}>{delivery.status}</span></td>
                    <td>{delivery.attempts}</td>
                    <td>{delivery.responseCode ?? "—"}</td>
                    <td>{formatDate(delivery.createdAt)}</td>
                    <td className="row-actions">
                      {canWrite && (delivery.status === "failed" || delivery.status === "dead") && selectedEndpoint.active && (
                        <button className="text-action" disabled={replayMutation.isPending} onClick={() => {
                          if (window.confirm("Replay this failed webhook delivery? The destination may receive the event again.")) replayMutation.mutate(delivery.id);
                        }}><RotateCw size={14} /> Replay</button>
                      )}
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          {deliveriesQuery.data?.some((delivery) => delivery.lastError) && (
            <div className="delivery-errors">
              {deliveriesQuery.data.filter((delivery) => delivery.lastError).map((delivery) => (
                <details key={delivery.id}><summary>{delivery.eventType} · delivery error</summary><pre>{delivery.lastError}</pre></details>
              ))}
            </div>
          )}
        </section>
      )}

      <div className="page-note"><Activity size={14} /> Delivery states shown here are returned by ERA; replay requests are never automatically retried.</div>
    </div>
  );
}
