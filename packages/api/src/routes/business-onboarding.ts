import { Router, type Request, type Response, type NextFunction } from "express";
import { Pool } from "pg";
import { z } from "zod";
import { createHash } from "node:crypto";
import {
  createBusinessProfile,
  getBusinessProfileByMerchant,
  updateBusinessProfile,
  createKybApplication,
  getKybApplicationByMerchant,
  transitionKybStatus,
  isValidKybTransition,
  uploadKybDocument,
  listKybDocuments,
  reviewKybDocument,
  createInvitation,
  getInvitationByToken,
  getPendingInvitationByEmail,
  listInvitations,
  acceptInvitation,
  revokeInvitation,
  getOnboardingStatus,
  type OnboardingStatus,
} from "../lib/business-onboarding.js";
import { hashPhone } from "../lib/auth-password.js";
import {
  authenticatePortalSession,
  requireAuth,
  getAuthContext,
  getPortalSettings,
  PORTAL_SESSION_COOKIE,
  clearAuthCookie,
} from "../lib/auth.js";

const router = Router();

function requirePoolAuth(req: Request, res: Response, next: NextFunction): void {
  const pool = (req.app as { authPool?: Pool }).authPool;
  if (!pool) {
    res.status(503).json({ error: "authentication_not_available" });
    return;
  }
  const middleware = requireAuth(pool);
  middleware(req, res, next);
}

/* ------------------------------------------------------------------ */
/* Business registration                                              */
/* ------------------------------------------------------------------ */

const BusinessRegisterSchema = z.object({
  legalName: z.string().trim().min(1).max(200),
  tradingName: z.string().trim().min(1).max(200).optional(),
  country: z.string().trim().min(2).max(2),
  businessType: z.enum(["registered_company", "sole_proprietor", "freelancer", "partnership", "other"]),
  industry: z.string().trim().min(1).max(100).optional(),
  registrationNumber: z.string().trim().min(1).max(100).optional(),
  taxIdentificationNumber: z.string().trim().min(1).max(100).optional(),
  registeredAddressLine1: z.string().trim().min(1).max(200).optional(),
  registeredAddressLine2: z.string().trim().max(200).optional(),
  registeredAddressCity: z.string().trim().min(1).max(100).optional(),
  registeredAddressState: z.string().trim().max(100).optional(),
  registeredAddressPostalCode: z.string().trim().max(20).optional(),
  registeredAddressCountry: z.string().trim().min(2).max(2).optional(),
  operatingAddressLine1: z.string().trim().max(200).optional(),
  operatingAddressLine2: z.string().trim().max(200).optional(),
  operatingAddressCity: z.string().trim().max(100).optional(),
  operatingAddressState: z.string().trim().max(100).optional(),
  operatingAddressPostalCode: z.string().trim().max(20).optional(),
  operatingAddressCountry: z.string().trim().min(2).max(2).optional(),
  website: z.string().url().optional(),
  contactEmail: z.string().trim().email().max(320).optional(),
  contactPhone: z.string().trim().min(1).max(20).optional(),
  registrationDate: z.string().datetime().optional(),
});

router.post("/businesses/register", requirePoolAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;
    const data = BusinessRegisterSchema.parse(req.body);

    // Check if a business profile already exists for this merchant
    const existing = await getBusinessProfileByMerchant(pool, ctx.merchantId);
    if (existing) {
      res.status(409).json({ error: "business_already_registered", message: "A business profile already exists for this merchant" });
      return;
    }

    const profile = await createBusinessProfile(pool, ctx.merchantId, data);

    // Initialize KYB application as NOT_STARTED
    await createKybApplication(pool, ctx.merchantId, ctx.userId);

    res.status(201).json({
      business: profile,
      message: "Business registered successfully. KYB verification has not yet started.",
    });
  } catch (err) {
    next(err);
  }
});

router.get("/businesses/profile", requirePoolAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session") {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;
    const profile = await getBusinessProfileByMerchant(pool, ctx.merchantId);

    if (!profile) {
      res.status(404).json({ error: "business_not_found", message: "No business profile found for this merchant" });
      return;
    }

    res.json({ business: profile });
  } catch (err) {
    next(err);
  }
});

router.patch("/businesses/profile", requirePoolAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;
    const data = BusinessRegisterSchema.partial().parse(req.body);

    const profile = await updateBusinessProfile(pool, ctx.merchantId, data);
    if (!profile) {
      res.status(404).json({ error: "business_not_found", message: "No business profile found for this merchant" });
      return;
    }

    res.json({ business: profile, message: "Business profile updated." });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/* KYB application                                                    */
/* ------------------------------------------------------------------ */

router.get("/businesses/kyb", requirePoolAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session") {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;
    const kyb = await getKybApplicationByMerchant(pool, ctx.merchantId);

    res.json({ kybApplication: kyb });
  } catch (err) {
    next(err);
  }
});

router.post("/businesses/kyb/start", requirePoolAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;
    const kyb = await createKybApplication(pool, ctx.merchantId, ctx.userId);

    res.json({
      kybApplication: kyb,
      message: "KYB application started.",
    });
  } catch (err) {
    next(err);
  }
});

const KybTransitionSchema = z.object({
  status: z.enum([
    "NOT_STARTED", "IN_PROGRESS", "SUBMITTED", "UNDER_REVIEW",
    "ADDITIONAL_INFORMATION_REQUIRED", "APPROVED", "REJECTED", "EXPIRED", "SUSPENDED"
  ]),
  rejectionReason: z.string().max(1000).optional(),
});

router.post("/businesses/kyb/transition", requirePoolAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;
    const { status, rejectionReason } = KybTransitionSchema.parse(req.body);

    // Only allow APPROVED/REJECTED/ADDITIONAL_INFORMATION_REQUIRED transitions via this endpoint
    // (these represent review decisions). SUBMITTED is done via document upload completion.
    const allowedReviewStatuses = ["APPROVED", "REJECTED", "ADDITIONAL_INFORMATION_REQUIRED"];
    if (!allowedReviewStatuses.includes(status)) {
      res.status(400).json({ error: "transition_not_allowed", message: `Status '${status}' cannot be set via this endpoint` });
      return;
    }

    const updated = await transitionKybStatus(pool, ctx.merchantId, status, {
      userId: ctx.userId,
      rejectionReason,
    });

    res.json({
      kybApplication: updated,
      message: `KYB application ${status.toLowerCase()}.`,
    });
  } catch (err: any) {
    if (err.message && err.message.includes("Invalid KYB transition")) {
      res.status(400).json({ error: "invalid_transition", message: err.message });
      return;
    }
    if (err.message && err.message.includes("not found")) {
      res.status(404).json({ error: "kyb_not_found", message: err.message });
      return;
    }
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/* KYB documents                                                      */
/* ------------------------------------------------------------------ */

const DocumentUploadSchema = z.object({
  documentType: z.enum([
    "certificate_of_incorporation", "business_registration", "tax_identification",
    "proof_of_address", "government_id", "beneficial_ownership", "authorization_letter", "other"
  ]),
  documentName: z.string().trim().min(1).max(200),
  storageKey: z.string().trim().min(1).max(500),
  contentType: z.string(),
  sizeBytes: z.number().int().positive().max(10 * 1024 * 1024),
  sha256: z.string().trim().length(64),
  expiryDate: z.string().datetime().optional(),
});

router.post("/businesses/kyb/documents", requirePoolAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;

    // Get or create KYB application
    let kyb = await getKybApplicationByMerchant(pool, ctx.merchantId);
    if (!kyb) {
      kyb = await createKybApplication(pool, ctx.merchantId, ctx.userId);
    }

    const data = DocumentUploadSchema.parse(req.body);
    const document = await uploadKybDocument(pool, kyb.id, ctx.merchantId, data);

    // Transition to IN_PROGRESS if NOT_STARTED
    if (kyb.status === "NOT_STARTED") {
      await transitionKybStatus(pool, ctx.merchantId, "IN_PROGRESS", { userId: ctx.userId });
    }

    res.status(201).json({
      document,
      message: "Document uploaded successfully.",
    });
  } catch (err: any) {
    if (err.message && err.message.includes("Unsupported document type")) {
      res.status(400).json({ error: "unsupported_document_type", message: err.message });
      return;
    }
    if (err.message && err.message.includes("exceeds maximum size")) {
      res.status(400).json({ error: "document_too_large", message: err.message });
      return;
    }
    next(err);
  }
});

router.get("/businesses/kyb/documents", requirePoolAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session") {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;
    const kyb = await getKybApplicationByMerchant(pool, ctx.merchantId);

    if (!kyb) {
      res.json({ documents: [] });
      return;
    }

    const documents = await listKybDocuments(pool, kyb.id);
    res.json({ documents });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/* Invitations                                                        */
/* ------------------------------------------------------------------ */

const InvitationCreateSchema = z.object({
  invitedEmail: z.string().trim().email().max(320),
  role: z.enum(["owner", "admin", "developer", "finance", "viewer", "operator", "auditor"]),
});

router.post("/businesses/invitations", requirePoolAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;
    const { invitedEmail, role } = InvitationCreateSchema.parse(req.body);

    const { invitation, token } = await createInvitation(pool, ctx.merchantId, ctx.userId, invitedEmail, role);

    res.status(201).json({
      invitation,
      token,
      message: "Invitation created. Share the token with the invitee to complete acceptance.",
    });
  } catch (err) {
    next(err);
  }
});

router.get("/businesses/invitations", requirePoolAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session") {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;
    const invitations = await listInvitations(pool, ctx.merchantId);

    res.json({ invitations });
  } catch (err) {
    next(err);
  }
});

router.delete("/businesses/invitations/:invitationId", requirePoolAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session") {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;
    const { invitationId } = z.object({ invitationId: z.string().uuid() }).parse(req.params);

    const revoked = await revokeInvitation(pool, invitationId, ctx.merchantId);
    if (!revoked) {
      res.status(404).json({ error: "invitation_not_found", message: "Invitation not found or already processed" });
      return;
    }

    res.json({ message: "Invitation revoked." });
  } catch (err) {
    next(err);
  }
});

router.post("/businesses/invitations/accept", async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const pool = (req.app as { authPool?: Pool }).authPool;
    if (!pool) {
      res.status(503).json({ error: "authentication_not_available" });
      return;
    }

    const { token } = z.object({ token: z.string().min(1) }).parse(req.body);

    // The user must be authenticated to accept an invitation
    const ctx = await authenticatePortalSession(req, pool);
    if (!ctx || !ctx.userId) {
      res.status(401).json({ error: "unauthorized", message: "Authentication required to accept an invitation" });
      return;
    }

    const result = await acceptInvitation(pool, token, ctx.userId);
    if (!result) {
      res.status(400).json({ error: "invitation_invalid", message: "Invitation is invalid, expired, or already accepted" });
      return;
    }

    res.json({
      merchantId: result.merchantId,
      role: result.role,
      message: "Invitation accepted. You now have access to the business workspace.",
    });
  } catch (err) {
    next(err);
  }
});

/* ------------------------------------------------------------------ */
/* Onboarding status                                                  */
/* ------------------------------------------------------------------ */

router.get("/auth/onboarding-status", requirePoolAuth, async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const ctx = getAuthContext(req);
    if (ctx.authType !== "portal_session" || !ctx.userId) {
      res.status(403).json({ error: "forbidden" });
      return;
    }

    const pool = (req.app as { authPool?: Pool }).authPool!;

    // Get user email from credentials
    const credResult = await pool.query(
      `SELECT email, phone FROM portal_user_credentials WHERE email = $1`,
      [ctx.portalUser?.email ?? ""]
    );
    const email = credResult.rows[0]?.email ?? null;
    const phone = credResult.rows[0]?.phone ?? null;

    const status = await getOnboardingStatus(pool, ctx.userId, email ?? "", phone ?? null);

    res.json({ onboarding: status });
  } catch (err) {
    next(err);
  }
});

export { router as businessRouter };
