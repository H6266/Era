import { useQuery } from "@tanstack/react-query";
import { portalApi } from "../../api";
import { Card, CardHeader } from "../../components/ui/Card";
import { PageHeader } from "../../components/ui/PageHeader";

const eventLabels: Record<string, string> = {
  login_started: "Sign-in started",
  login_succeeded: "Signed in",
  login_denied: "Sign-in denied",
  signup_requested: "Access requested",
  logout: "Signed out"
};

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unavailable"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export default function SecurityActivityPage() {
  const activityQuery = useQuery({
    queryKey: ["portal-auth-activity"],
    queryFn: portalApi.getAuthActivity,
    retry: false
  });

  return (
    <div className="page-wrap">
      <PageHeader
        eyebrow="ACCOUNT SECURITY"
        title="Sign-in activity"
        description="Review recent sign-in and access-request events associated with your verified email."
      />
      <Card>
        <CardHeader
          title="Recent activity"
          description="Only your own sign-in activity is shown. Credentials and provider tokens are never included."
        />
        {activityQuery.isPending && <div className="table-state">Loading sign-in activity…</div>}
        {activityQuery.isError && <div className="table-state table-error" role="alert">{activityQuery.error.message}</div>}
        {activityQuery.data && activityQuery.data.length === 0 && (
          <div className="table-state">No sign-in activity has been recorded yet.</div>
        )}
        {activityQuery.data && activityQuery.data.length > 0 && (
          <div className="responsive-table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Activity</th><th>Provider</th><th>Result</th><th>Details</th><th>Time</th></tr>
              </thead>
              <tbody>
                {activityQuery.data.map((event, index) => (
                  <tr key={`${event.request_id}-${index}`}>
                    <td>{eventLabels[event.event] ?? "Account activity"}</td>
                    <td>{event.provider === "google" ? "Google (Gmail)" : event.provider === "apple" ? "Apple" : "Configured provider"}</td>
                    <td>{event.outcome}</td>
                    <td>{event.reason_code?.replaceAll("_", " ") ?? "—"}</td>
                    <td>{formatDate(event.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
