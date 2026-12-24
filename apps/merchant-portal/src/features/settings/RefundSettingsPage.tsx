import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck } from "lucide-react";
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { ApiError, portalApi, type RefundPolicy } from "../../api";
import { usePortalSession } from "../../session-context";
import { PageHeader } from "../../components/ui/PageHeader";

interface PolicyFormValues {
  maxRefundPercentage: number | undefined;
  maxRefundAmount: number | undefined;
  allowPartialRefunds: "" | "true" | "false";
  refundWindowDays: number | undefined;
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
    formState: { isDirty, errors }
  } = useForm<PolicyFormValues>({
    defaultValues: {
      maxRefundPercentage: undefined,
      maxRefundAmount: undefined,
      allowPartialRefunds: "",
      refundWindowDays: undefined
    }
  });

  useEffect(() => {
    if (policy) {
      reset({
        maxRefundPercentage: policy.maxRefundPercentage,
        maxRefundAmount: policy.maxRefundAmount ?? undefined,
        allowPartialRefunds: policy.allowPartialRefunds ? "true" : "false",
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
        allowPartialRefunds: values.allowPartialRefunds === "true",
        refundWindowDays: values.refundWindowDays
      };
      if (body.maxRefundPercentage === undefined || body.refundWindowDays === undefined || !values.allowPartialRefunds) {
        throw new Error("Complete all required refund policy settings before saving.");
      }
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
        allowPartialRefunds: savedPolicy.allowPartialRefunds ? "true" : "false",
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
      <PageHeader eyebrow="SETTINGS" title="Refund settings" description="Configure the merchant policy enforced by ERA at refund time." />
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
              <input className="text-input" type="number" min="1" max="100" step="1" required {...register("maxRefundPercentage", {
                valueAsNumber: true,
                required: "Enter the maximum refund percentage.",
                min: { value: 1, message: "Enter a percentage from 1 to 100." },
                max: { value: 100, message: "Enter a percentage from 1 to 100." }
              })} />
              {errors.maxRefundPercentage && <span className="field-error">{errors.maxRefundPercentage.message}</span>}
            </label>
            <label className="filter-control">
              <span>Absolute maximum · minor units</span>
              <input className="text-input" type="number" min="1" step="1" placeholder="Leave blank for no additional cap" {...register("maxRefundAmount", { valueAsNumber: true, min: 1 })} />
            </label>
            <label className="filter-control">
              <span>Refund window · days</span>
              <input className="text-input" type="number" min="1" max="3650" step="1" required {...register("refundWindowDays", {
                valueAsNumber: true,
                required: "Enter the refund window.",
                min: { value: 1, message: "Enter a refund window from 1 to 3650 days." },
                max: { value: 3650, message: "Enter a refund window from 1 to 3650 days." }
              })} />
              {errors.refundWindowDays && <span className="field-error">{errors.refundWindowDays.message}</span>}
            </label>
          </div>
          <label className="scope-option policy-toggle">
            <span><strong>Partial refund rule</strong><small>Choose whether ERA should accept partial refund requests.</small></span>
            <select required aria-label="Partial refund rule" {...register("allowPartialRefunds", { required: "Choose whether partial refunds are allowed." })}>
              <option value="">Choose allow or disallow</option>
              <option value="true">Allow partial refunds</option>
              <option value="false">Disallow partial refunds</option>
            </select>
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
