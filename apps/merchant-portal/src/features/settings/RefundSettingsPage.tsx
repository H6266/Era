import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { ApiError, portalApi, type RefundPolicy } from "../../api";
import { usePortalSession } from "../../session-context";

interface PolicyFormValues {
  maxRefundPercentage: number;
  maxRefundAmount: number | undefined;
  allowPartialRefunds: boolean;
  refundWindowDays: number;
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Unavailable"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export default function RefundSettingsPage() {
  const session = usePortalSession();
  const queryClient = useQueryClient();
  const canRead = session.scopes.includes("policies:read");
  const canWrite = session.scopes.includes("policies:write");
  const policyQuery = useQuery({
    queryKey: ["refund-policy"],
    queryFn: portalApi.getRefundPolicy,
    enabled: canRead,
    retry: false
  });
  const policy = policyQuery.data;
  const {
    register,
    handleSubmit,
    reset,
    formState: { isDirty }
  } = useForm<PolicyFormValues>({
    defaultValues: {
      maxRefundPercentage: 100,
      maxRefundAmount: undefined,
      allowPartialRefunds: true,
      refundWindowDays: 30
    }
  });

  useEffect(() => {
    if (policy) {
      reset({
        maxRefundPercentage: policy.maxRefundPercentage,
        maxRefundAmount: policy.maxRefundAmount ?? undefined,
        allowPartialRefunds: policy.allowPartialRefunds,
        refundWindowDays: policy.refundWindowDays
      });
    }
  }, [policy, reset]);

  const saveMutation = useMutation({
    mutationFn: async (values: PolicyFormValues) => {
      const body = {
        maxRefundPercentage: values.maxRefundPercentage,
        maxRefundAmount: values.maxRefundAmount !== undefined && Number.isFinite(values.maxRefundAmount)
          ? values.maxRefundAmount
          : null,
        allowPartialRefunds: values.allowPartialRefunds,
        refundWindowDays: values.refundWindowDays
      };
      return policy
        ? portalApi.updateRefundPolicy(body, session.csrfToken)
        : portalApi.createRefundPolicy({
            maxRefundPercentage: body.maxRefundPercentage,
            maxRefundAmount: body.maxRefundAmount,
            allowPartialRefunds: body.allowPartialRefunds,
            refundWindowDays: body.refundWindowDays
          }, session.csrfToken);
    },
    onSuccess: async (savedPolicy) => {
      queryClient.setQueryData<RefundPolicy>(["refund-policy"], savedPolicy);
      reset({
        maxRefundPercentage: savedPolicy.maxRefundPercentage,
        maxRefundAmount: savedPolicy.maxRefundAmount ?? undefined,
        allowPartialRefunds: savedPolicy.allowPartialRefunds,
        refundWindowDays: savedPolicy.refundWindowDays
      });
    }
  });

  const missingPolicy = policyQuery.isError &&
    policyQuery.error instanceof ApiError &&
    policyQuery.error.status === 404;

  if (!canRead) {
    return (
      <div className="page-wrap">
        <div className="eyebrow">SETTINGS</div>
        <h1>Refund settings</h1>
        <div className="notice notice-info" role="status">
          <div className="notice-icon"><ShieldCheck size={17} /></div>
          <div><strong>Your role cannot read refund policy</strong><p>Ask a merchant administrator to review policy permissions. ERA still enforces policy values on every refund.</p></div>
        </div>
      </div>
    );
  }

  return (
    <div className="page-wrap">
      <div className="eyebrow">SETTINGS</div>
      <div className="feature-heading">
        <div><h1>Refund settings</h1><p className="page-subtitle">Configure the merchant policy enforced by ERA at refund time.</p></div>
      </div>
      <div className="notice notice-info refund-note">
        <div className="notice-icon"><ShieldCheck size={17} /></div>
        <div><strong>ERA remains the source of truth</strong><p>The portal does not bypass provider or ledger safeguards. Leave the absolute cap blank if no additional minor-unit maximum is required.</p></div>
      </div>
      {policyQuery.isPending && <div className="table-state">Loading refund policy…</div>}
      {policyQuery.isError && !missingPolicy && <div className="notice notice-error" role="alert">{policyQuery.error.message}</div>}
      {(policyQuery.isSuccess || missingPolicy) && (
        <form className="form-panel" onSubmit={handleSubmit((values) => saveMutation.mutate(values))}>
          {missingPolicy && <div className="notice notice-info"><div><strong>No refund policy is configured</strong><p>Saving this form will create the merchant policy with your selected values.</p></div></div>}
          <div className="refund-policy-grid">
            <label className="filter-control">
              <span>Maximum refund percentage</span>
              <input className="text-input" type="number" min="1" max="100" step="1" {...register("maxRefundPercentage", { valueAsNumber: true })} />
            </label>
            <label className="filter-control">
              <span>Absolute maximum · minor units</span>
              <input className="text-input" type="number" min="1" step="1" placeholder="No additional cap" {...register("maxRefundAmount", { valueAsNumber: true })} />
            </label>
            <label className="filter-control">
              <span>Refund window · days</span>
              <input className="text-input" type="number" min="1" max="3650" step="1" {...register("refundWindowDays", { valueAsNumber: true })} />
            </label>
          </div>
          <label className="scope-option policy-toggle">
            <input type="checkbox" {...register("allowPartialRefunds")} />
            <span><strong>Allow partial refunds</strong><small>When disabled, ERA will reject partial refund requests.</small></span>
          </label>
          {saveMutation.isError && <div className="notice notice-error" role="alert">{saveMutation.error.message}</div>}
          {saveMutation.isSuccess && <div className="notice notice-success" role="status">Refund policy saved.</div>}
          {policy && <div className="page-note">Current policy created {formatDate(policy.createdAt)} · updated {formatDate(policy.updatedAt)}</div>}
          <div className="form-actions">
            <span>Changing policy affects future ERA refund validations.</span>
            {canWrite
              ? <button className="button button-primary" type="submit" disabled={!isDirty && Boolean(policy) || saveMutation.isPending}>{saveMutation.isPending ? "Saving…" : policy ? "Save policy" : "Create policy"}</button>
              : <span className="scope-count">Read-only for this role</span>}
          </div>
        </form>
      )}
    </div>
  );
}
