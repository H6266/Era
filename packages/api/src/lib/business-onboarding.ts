import { Pool, type PoolClient } from "pg";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { emailService } from "./email.js";
import { smsService } from "./sms.js";

const KYB_STATUSES = [
  "NOT_STARTED", "IN_PROGRESS", "SUBMITTED", "UNDER_REVIEW",
  "ADDITIONAL_INFORMATION_REQUIRED", "APPROVED", "REJECTED", "EXPIRED", "SUSPENDED"
] as const;

type KybStatus = (typeof KYB_STATUSES)[number];

const INVITATION_TTL_HOURS = 72;
const DOCUMENT_MAX_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
const ALLOWED_DOCUMENT_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
];

export interface BusinessProfile {
  id: string;
  merchantId: string;
  legalName: string;
  tradingName: string | null;
  country: string;
  businessType: string;
  industry: string | null;
  registrationNumber: string | null;
  taxIdentificationNumber: string | null;
  registeredAddressLine1: string | null;
  registeredAddressLine2: string | null;
  registeredAddressCity: string | null;
  registeredAddressState: string | null;
  registeredAddressPostalCode: string | null;
  registeredAddressCountry: string | null;
  operatingAddressLine1: string | null;
  operatingAddressLine2: string | null;
  operatingAddressCity: string | null;
  operatingAddressState: string | null;
  operatingAddressPostalCode: string | null;
  operatingAddressCountry: string | null;
  website: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  registrationDate: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KybApplication {
  id: string;
  merchantId: string;
  userId: string | null;
  status: KybStatus;
  submittedAt: string | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
  rejectionReason: string | null;
  additionalInfoRequestedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KybDocument {
  id: string;
  kybApplicationId: string;
  merchantId: string;
  documentType: string;
  documentName: string;
  storageKey: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  expiryDate: string | null;
  status: string;
  reviewNotes: string | null;
  uploadedAt: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
}

export interface Invitation {
  id: string;
  merchantId: string;
  invitedBy: string | null;
  invitedEmail: string;
  role: string;
  expiresAt: string;
  acceptedAt: string | null;
  acceptedBy: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

/* ------------------------------------------------------------------ */
/* Business profile                                                   */
/* ------------------------------------------------------------------ */

export async function createBusinessProfile(
  pool: Pool,
  merchantId: string,
  data: {
    legalName: string;
    tradingName?: string;
    country: string;
    businessType: string;
    industry?: string;
    registrationNumber?: string;
    taxIdentificationNumber?: string;
    registeredAddressLine1?: string;
    registeredAddressLine2?: string;
    registeredAddressCity?: string;
    registeredAddressState?: string;
    registeredAddressPostalCode?: string;
    registeredAddressCountry?: string;
    operatingAddressLine1?: string;
    operatingAddressLine2?: string;
    operatingAddressCity?: string;
    operatingAddressState?: string;
    operatingAddressPostalCode?: string;
    operatingAddressCountry?: string;
    website?: string;
    contactEmail?: string;
    contactPhone?: string;
    registrationDate?: string;
  }
): Promise<BusinessProfile> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO business_profiles
       (id, merchant_id, legal_name, trading_name, country, business_type, industry,
        registration_number, tax_identification_number,
        registered_address_line1, registered_address_line2, registered_address_city,
        registered_address_state, registered_address_postal_code, registered_address_country,
        operating_address_line1, operating_address_line2, operating_address_city,
        operating_address_state, operating_address_postal_code, operating_address_country,
        website, contact_email, contact_phone, registration_date)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`,
    [
      id, merchantId, data.legalName, data.tradingName ?? null, data.country,
      data.businessType, data.industry ?? null, data.registrationNumber ?? null,
      data.taxIdentificationNumber ?? null, data.registeredAddressLine1 ?? null,
      data.registeredAddressLine2 ?? null, data.registeredAddressCity ?? null,
      data.registeredAddressState ?? null, data.registeredAddressPostalCode ?? null,
      data.registeredAddressCountry ?? null, data.operatingAddressLine1 ?? null,
      data.operatingAddressLine2 ?? null, data.operatingAddressCity ?? null,
      data.operatingAddressState ?? null, data.operatingAddressPostalCode ?? null,
      data.operatingAddressCountry ?? null, data.website ?? null,
      data.contactEmail ?? null, data.contactPhone ?? null,
      data.registrationDate ?? null
    ]
  );
  const profile = await getBusinessProfileByMerchant(pool, merchantId);
  if (!profile) throw new Error("Business profile was not created");
  return profile;
}

export async function getBusinessProfileByMerchant(
  pool: Pool,
  merchantId: string
): Promise<BusinessProfile | null> {
  const result = await pool.query(
    `SELECT id, merchant_id, legal_name, trading_name, country, business_type, industry,
            registration_number, tax_identification_number,
            registered_address_line1, registered_address_line2, registered_address_city,
            registered_address_state, registered_address_postal_code, registered_address_country,
            operating_address_line1, operating_address_line2, operating_address_city,
            operating_address_state, operating_address_postal_code, operating_address_country,
            website, contact_email, contact_phone, registration_date,
            created_at, updated_at
     FROM business_profiles
     WHERE merchant_id = $1`,
    [merchantId]
  );
  if (!result.rows[0]) return null;
  return mapBusinessProfile(result.rows[0]);
}

export async function updateBusinessProfile(
  pool: Pool,
  merchantId: string,
  data: Partial<{
    legalName: string;
    tradingName: string;
    country: string;
    businessType: string;
    industry: string;
    registrationNumber: string;
    taxIdentificationNumber: string;
    registeredAddressLine1: string;
    registeredAddressLine2: string;
    registeredAddressCity: string;
    registeredAddressState: string;
    registeredAddressPostalCode: string;
    registeredAddressCountry: string;
    operatingAddressLine1: string;
    operatingAddressLine2: string;
    operatingAddressCity: string;
    operatingAddressState: string;
    operatingAddressPostalCode: string;
    operatingAddressCountry: string;
    website: string;
    contactEmail: string;
    contactPhone: string;
    registrationDate: string;
  }>
): Promise<BusinessProfile | null> {
  const fields: string[] = [];
  const values: unknown[] = [];
  let idx = 1;

  const setField = (key: string, value: unknown) => {
    if (value !== undefined) {
      fields.push(`${key} = $${idx++}`);
      values.push(value);
    }
  };

  setField("legal_name", data.legalName);
  setField("trading_name", data.tradingName);
  setField("country", data.country);
  setField("business_type", data.businessType);
  setField("industry", data.industry);
  setField("registration_number", data.registrationNumber);
  setField("tax_identification_number", data.taxIdentificationNumber);
  setField("registered_address_line1", data.registeredAddressLine1);
  setField("registered_address_line2", data.registeredAddressLine2);
  setField("registered_address_city", data.registeredAddressCity);
  setField("registered_address_state", data.registeredAddressState);
  setField("registered_address_postal_code", data.registeredAddressPostalCode);
  setField("registered_address_country", data.registeredAddressCountry);
  setField("operating_address_line1", data.operatingAddressLine1);
  setField("operating_address_line2", data.operatingAddressLine2);
  setField("operating_address_city", data.operatingAddressCity);
  setField("operating_address_state", data.operatingAddressState);
  setField("operating_address_postal_code", data.operatingAddressPostalCode);
  setField("operating_address_country", data.operatingAddressCountry);
  setField("website", data.website);
  setField("contact_email", data.contactEmail);
  setField("contact_phone", data.contactPhone);
  setField("registration_date", data.registrationDate);

  if (fields.length === 0) return getBusinessProfileByMerchant(pool, merchantId);

  fields.push("updated_at = NOW()");
  values.push(merchantId);

  await pool.query(
    `UPDATE business_profiles SET ${fields.join(", ")}
     WHERE merchant_id = $${idx}`,
    values
  );

  return getBusinessProfileByMerchant(pool, merchantId);
}

function mapBusinessProfile(row: any): BusinessProfile {
  return {
    id: row.id,
    merchantId: row.merchant_id,
    legalName: row.legal_name,
    tradingName: row.trading_name,
    country: row.country,
    businessType: row.business_type,
    industry: row.industry,
    registrationNumber: row.registration_number,
    taxIdentificationNumber: row.tax_identification_number,
    registeredAddressLine1: row.registered_address_line1,
    registeredAddressLine2: row.registered_address_line2,
    registeredAddressCity: row.registered_address_city,
    registeredAddressState: row.registered_address_state,
    registeredAddressPostalCode: row.registered_address_postal_code,
    registeredAddressCountry: row.registered_address_country,
    operatingAddressLine1: row.operating_address_line1,
    operatingAddressLine2: row.operating_address_line2,
    operatingAddressCity: row.operating_address_city,
    operatingAddressState: row.operating_address_state,
    operatingAddressPostalCode: row.operating_address_postal_code,
    operatingAddressCountry: row.operating_address_country,
    website: row.website,
    contactEmail: row.contact_email,
    contactPhone: row.contact_phone,
    registrationDate: row.registration_date,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/* ------------------------------------------------------------------ */
/* KYB application                                                    */
/* ------------------------------------------------------------------ */

const KYB_TRANSITIONS: Record<KybStatus, KybStatus[]> = {
  NOT_STARTED: ["IN_PROGRESS"],
  IN_PROGRESS: ["SUBMITTED", "NOT_STARTED"],
  SUBMITTED: ["UNDER_REVIEW", "REJECTED", "EXPIRED"],
  UNDER_REVIEW: ["APPROVED", "REJECTED", "ADDITIONAL_INFORMATION_REQUIRED"],
  ADDITIONAL_INFORMATION_REQUIRED: ["IN_PROGRESS", "SUBMITTED", "REJECTED", "EXPIRED"],
  APPROVED: ["SUSPENDED"],
  REJECTED: ["IN_PROGRESS"],
  EXPIRED: ["IN_PROGRESS"],
  SUSPENDED: ["APPROVED", "REJECTED"],
};

export function isValidKybTransition(from: KybStatus, to: KybStatus): boolean {
  return KYB_TRANSITIONS[from]?.includes(to) ?? false;
}

export async function createKybApplication(
  pool: Pool,
  merchantId: string,
  userId: string
): Promise<KybApplication> {
  const id = randomUUID();
  // Check if an application already exists
  const existing = await pool.query(
    `SELECT id FROM kyb_applications WHERE merchant_id = $1`,
    [merchantId]
  );
  if (existing.rows[0]) {
    // Reset to NOT_STARTED
    await pool.query(
      `UPDATE kyb_applications
       SET status = 'NOT_STARTED', submitted_at = NULL, reviewed_at = NULL,
           reviewed_by = NULL, rejection_reason = NULL,
           additional_info_requested_at = NULL, expires_at = NULL,
           updated_at = NOW()
        WHERE merchant_id = $1`,
      [merchantId]
    );
    const kyb = await getKybApplicationByMerchant(pool, merchantId);
    if (!kyb) throw new Error("KYB application was not created");
    return kyb;
  }

  await pool.query(
    `INSERT INTO kyb_applications (id, merchant_id, user_id, status)
     VALUES ($1, $2, $3, 'NOT_STARTED')`,
    [id, merchantId, userId]
  );
  const kyb = await getKybApplicationByMerchant(pool, merchantId);
  if (!kyb) throw new Error("KYB application was not created");
  return kyb;
}

export async function getKybApplicationByMerchant(
  pool: Pool,
  merchantId: string
): Promise<KybApplication | null> {
  const result = await pool.query(
    `SELECT id, merchant_id, user_id, status, submitted_at, reviewed_at, reviewed_by,
            rejection_reason, additional_info_requested_at, expires_at, created_at, updated_at
     FROM kyb_applications
     WHERE merchant_id = $1`,
    [merchantId]
  );
  if (!result.rows[0]) return null;
  return mapKybApplication(result.rows[0]);
}

export async function transitionKybStatus(
  pool: Pool,
  merchantId: string,
  newStatus: KybStatus,
  actor: { userId?: string; rejectionReason?: string }
): Promise<KybApplication> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const current = await client.query<KybApplicationRow>(
      `SELECT id, merchant_id, user_id, status, submitted_at, reviewed_at, reviewed_by,
              rejection_reason, additional_info_requested_at, expires_at, created_at, updated_at
       FROM kyb_applications
       WHERE merchant_id = $1
       FOR UPDATE`,
      [merchantId]
    );

    if (!current.rows[0]) {
      await client.query("ROLLBACK");
      throw new Error("KYB application not found");
    }

    const from = current.rows[0].status as KybStatus;
    if (!isValidKybTransition(from, newStatus)) {
      await client.query("ROLLBACK");
      throw new Error(`Invalid KYB transition: ${from} -> ${newStatus}`);
    }

    const now = new Date();
    const fields: string[] = ["status = $3", "updated_at = NOW()"];
    const values: unknown[] = [merchantId, newStatus, now];

    if (newStatus === "SUBMITTED") {
      fields.push("submitted_at = NOW()");
    }
    if (newStatus === "UNDER_REVIEW") {
      fields.push("reviewed_by = $4");
      values.push(actor.userId ?? null);
    }
    if (newStatus === "APPROVED" || newStatus === "REJECTED") {
      fields.push("reviewed_at = NOW()");
      fields.push("reviewed_by = $4");
      values.push(actor.userId ?? null);
    }
    if (newStatus === "REJECTED" && actor.rejectionReason) {
      fields.push("rejection_reason = $5");
      values.push(actor.rejectionReason);
    }
    if (newStatus === "ADDITIONAL_INFORMATION_REQUIRED") {
      fields.push("additional_info_requested_at = NOW()");
    }

    const idx = fields.length;
    fields.push(`updated_at = NOW()`);
    values.push(merchantId);

    await client.query(
      `UPDATE kyb_applications SET ${fields.join(", ")} WHERE merchant_id = $${idx}`,
      values
    );

    await client.query("COMMIT");
    const kyb = await getKybApplicationByMerchant(pool, merchantId);
    if (!kyb) throw new Error("KYB application was not found after transition");
    return kyb;
  } catch (_err) {
    await client.query("ROLLBACK");
    throw _err;
  } finally {
    client.release();
  }
}

interface KybApplicationRow {
  id: string;
  merchant_id: string;
  user_id: string | null;
  status: string;
  submitted_at: Date | null;
  reviewed_at: Date | null;
  reviewed_by: string | null;
  rejection_reason: string | null;
  additional_info_requested_at: Date | null;
  expires_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function mapKybApplication(row: KybApplicationRow): KybApplication {
  return {
    id: row.id,
    merchantId: row.merchant_id,
    userId: row.user_id,
    status: row.status as KybStatus,
    submittedAt: row.submitted_at?.toISOString() ?? null,
    reviewedAt: row.reviewed_at?.toISOString() ?? null,
    reviewedBy: row.reviewed_by,
    rejectionReason: row.rejection_reason,
    additionalInfoRequestedAt: row.additional_info_requested_at?.toISOString() ?? null,
    expiresAt: row.expires_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* KYB documents                                                      */
/* ------------------------------------------------------------------ */

export interface DocumentUploadResult {
  documentId: string;
  storageKey: string;
  sha256: string;
  sizeBytes: number;
}

export async function uploadKybDocument(
  pool: Pool,
  kybApplicationId: string,
  merchantId: string,
  data: {
    documentType: string;
    documentName: string;
    storageKey: string;
    contentType: string;
    sizeBytes: number;
    sha256: string;
    expiryDate?: string;
  }
): Promise<KybDocument> {
  if (!ALLOWED_DOCUMENT_TYPES.includes(data.contentType)) {
    throw new Error(`Unsupported document type: ${data.contentType}`);
  }
  if (data.sizeBytes > DOCUMENT_MAX_SIZE_BYTES) {
    throw new Error(`Document exceeds maximum size of ${DOCUMENT_MAX_SIZE_BYTES} bytes`);
  }

  const id = randomUUID();
  await pool.query(
    `INSERT INTO kyb_documents
       (id, kyb_application_id, merchant_id, document_type, document_name,
        storage_key, content_type, size_bytes, sha256, expiry_date)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      id, kybApplicationId, merchantId, data.documentType, data.documentName,
      data.storageKey, data.contentType, data.sizeBytes, data.sha256,
      data.expiryDate ?? null
    ]
  );
  const document = await getKybDocument(pool, id);
  if (!document) throw new Error("Document was not created");
  return document;
}

export async function getKybDocument(pool: Pool, id: string): Promise<KybDocument | null> {
  const result = await pool.query(
    `SELECT id, kyb_application_id, merchant_id, document_type, document_name,
            storage_key, content_type, size_bytes, sha256, expiry_date,
            status, review_notes, uploaded_at, reviewed_at, reviewed_by
     FROM kyb_documents
     WHERE id = $1`,
    [id]
  );
  if (!result.rows[0]) return null;
  return mapKybDocument(result.rows[0]);
}

export async function listKybDocuments(
  pool: Pool,
  kybApplicationId: string
): Promise<KybDocument[]> {
  const result = await pool.query(
    `SELECT id, kyb_application_id, merchant_id, document_type, document_name,
            storage_key, content_type, size_bytes, sha256, expiry_date,
            status, review_notes, uploaded_at, reviewed_at, reviewed_by
     FROM kyb_documents
     WHERE kyb_application_id = $1
     ORDER BY uploaded_at DESC`,
    [kybApplicationId]
  );
  return result.rows.map(mapKybDocument);
}

export async function reviewKybDocument(
  pool: Pool,
  documentId: string,
  status: "accepted" | "rejected",
  reviewer: string,
  notes?: string
): Promise<KybDocument | null> {
  await pool.query(
    `UPDATE kyb_documents
     SET status = $1, reviewed_at = NOW(), reviewed_by = $2, review_notes = $3
     WHERE id = $4`,
    [status, reviewer, notes ?? null, documentId]
  );
  return getKybDocument(pool, documentId);
}

function mapKybDocument(row: any): KybDocument {
  return {
    id: row.id,
    kybApplicationId: row.kyb_application_id,
    merchantId: row.merchant_id,
    documentType: row.document_type,
    documentName: row.document_name,
    storageKey: row.storage_key,
    contentType: row.content_type,
    sizeBytes: row.size_bytes,
    sha256: row.sha256,
    expiryDate: row.expiry_date,
    status: row.status,
    reviewNotes: row.review_notes,
    uploadedAt: row.uploaded_at,
    reviewedAt: row.reviewed_at,
    reviewedBy: row.reviewed_by,
  };
}

/* ------------------------------------------------------------------ */
/* Invitations                                                        */
/* ------------------------------------------------------------------ */

export async function createInvitation(
  pool: Pool,
  merchantId: string,
  invitedBy: string,
  invitedEmail: string,
  role: string,
  ttlHours: number = INVITATION_TTL_HOURS
): Promise<{ invitation: Invitation; token: string }> {
  const token = randomBytes(32).toString("hex");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const id = randomUUID();
  const normalizedEmail = invitedEmail.trim().toLowerCase();
  const emailHash = createHash("sha256").update(normalizedEmail).digest("hex");
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);

  // Revoke any existing pending invitations for this email
  await pool.query(
    `UPDATE portal_invitations SET status = 'revoked'
     WHERE merchant_id = $1 AND invited_email_hash = $2 AND status = 'pending'`,
    [merchantId, emailHash]
  );

  await pool.query(
    `INSERT INTO portal_invitations
       (id, merchant_id, invited_by, invited_email, invited_email_hash, role, token_hash, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id, merchantId, invitedBy, normalizedEmail, emailHash, role, tokenHash, expiresAt]
  );

  const invitation = await getInvitationByToken(pool, token);
  if (!invitation) throw new Error("Invitation was not created");
  return { invitation, token };
}

export async function getInvitationByToken(
  pool: Pool,
  token: string
): Promise<Invitation | null> {
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const result = await pool.query(
    `SELECT id, merchant_id, invited_by, invited_email, role, token_hash, expires_at,
            accepted_at, accepted_by, status, created_at, updated_at
     FROM portal_invitations
     WHERE token_hash = $1`,
    [tokenHash]
  );
  if (!result.rows[0]) return null;
  return mapInvitation(result.rows[0]);
}

export async function getPendingInvitationByEmail(
  pool: Pool,
  merchantId: string,
  email: string
): Promise<Invitation | null> {
  const normalizedEmail = email.trim().toLowerCase();
  const emailHash = createHash("sha256").update(normalizedEmail).digest("hex");
  const result = await pool.query(
    `SELECT id, merchant_id, invited_by, invited_email, role, token_hash, expires_at,
            accepted_at, accepted_by, status, created_at, updated_at
     FROM portal_invitations
     WHERE merchant_id = $1 AND invited_email_hash = $2 AND status = 'pending'
       AND expires_at > NOW()
     ORDER BY created_at DESC
     LIMIT 1`,
    [merchantId, emailHash]
  );
  if (!result.rows[0]) return null;
  return mapInvitation(result.rows[0]);
}

export async function listInvitations(
  pool: Pool,
  merchantId: string
): Promise<Invitation[]> {
  const result = await pool.query(
    `SELECT id, merchant_id, invited_by, invited_email, role, token_hash, expires_at,
            accepted_at, accepted_by, status, created_at, updated_at
     FROM portal_invitations
     WHERE merchant_id = $1
     ORDER BY created_at DESC`,
    [merchantId]
  );
  return result.rows.map(mapInvitation);
}

export async function acceptInvitation(
  pool: Pool,
  token: string,
  userId: string
): Promise<{ invitation: Invitation; merchantId: string; role: string } | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const invitation = await getInvitationByToken(pool, token);
    if (!invitation) {
      await client.query("ROLLBACK");
      return null;
    }
    if (invitation.status !== "pending") {
      await client.query("ROLLBACK");
      return null;
    }
    const now = new Date();
    if (invitation.expiresAt && new Date(invitation.expiresAt) <= now) {
      await client.query("ROLLBACK");
      return null;
    }

    await client.query(
      `UPDATE portal_invitations
       SET status = 'accepted', accepted_at = NOW(), accepted_by = $1, updated_at = NOW()
       WHERE id = $2`,
      [userId, invitation.id]
    );

    // Create membership
    await client.query(
      `INSERT INTO merchant_portal_memberships
         (id, user_id, merchant_id, invited_email, role, status)
       VALUES ($1,$2,$3,$4,$5,'active')
       ON CONFLICT (merchant_id, LOWER(invited_email)) DO UPDATE SET
         user_id = $2, role = $5, status = 'active', updated_at = NOW()`,
      [randomUUID(), userId, invitation.merchantId, invitation.invitedEmail, invitation.role]
    );

    await client.query("COMMIT");

    return {
      invitation,
      merchantId: invitation.merchantId,
      role: invitation.role,
    };
  } catch (_err) {
    await client.query("ROLLBACK");
    throw _err;
  } finally {
    client.release();
  }
}

export async function revokeInvitation(
  pool: Pool,
  invitationId: string,
  merchantId: string
): Promise<boolean> {
  const result = await pool.query(
    `UPDATE portal_invitations
     SET status = 'revoked', updated_at = NOW()
     WHERE id = $1 AND merchant_id = $2 AND status = 'pending'
     RETURNING id`,
    [invitationId, merchantId]
  );
  return result.rows.length > 0;
}

function mapInvitation(row: any): Invitation {
  return {
    id: row.id,
    merchantId: row.merchant_id,
    invitedBy: row.invited_by,
    invitedEmail: row.invited_email,
    role: row.role,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    acceptedBy: row.accepted_by,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/* ------------------------------------------------------------------ */
/* Onboarding status                                                  */
/* ------------------------------------------------------------------ */

export interface OnboardingStatus {
  emailVerified: boolean;
  phoneVerified: boolean;
  mfaEnrolled: boolean;
  businessProfileComplete: boolean;
  kybStatus: KybStatus | null;
  kybApplication: KybApplication | null;
  hasMembership: boolean;
  nextAction: string;
}

export async function getOnboardingStatus(
  pool: Pool,
  userId: string,
  email: string,
  phone: string | null
): Promise<OnboardingStatus> {
  const membershipsResult = await pool.query(
    `SELECT id, merchant_id FROM merchant_portal_memberships WHERE user_id = $1 AND status = 'active' LIMIT 1`,
    [userId]
  );
  const merchantId = membershipsResult.rows[0]?.merchant_id ?? null;

  const [mfaMethods, kybApp] = await Promise.all([
    pool.query(`SELECT id FROM portal_mfa_methods WHERE user_id = $1 AND is_verified = TRUE LIMIT 1`, [userId]),
    pool.query(`SELECT id FROM kyb_applications WHERE merchant_id = $1 ORDER BY created_at DESC LIMIT 1`, [merchantId ?? ""]),
  ]);

  const hasMfa = mfaMethods.rows.length > 0;
  const hasMembership = membershipsResult.rows.length > 0;

  let businessProfile: BusinessProfile | null = null;
  if (merchantId) {
    businessProfile = await getBusinessProfileByMerchant(pool, merchantId);
  }

  let kyb: KybApplication | null = null;
  if (kybApp.rows.length > 0) {
    kyb = mapKybApplication(kybApp.rows[0]);
  }

  // Determine next action
  let nextAction = "Complete your profile";
  if (!email) nextAction = "Verify your email address";
  else if (phone && !phone) nextAction = "Verify your phone number";
  else if (!hasMfa) nextAction = "Set up multi-factor authentication";
  else if (!businessProfile) nextAction = "Complete business registration";
  else if (!kyb) nextAction = "Start business verification (KYB)";
  else if (kyb.status === "NOT_STARTED") nextAction = "Start business verification (KYB)";
  else if (kyb.status === "IN_PROGRESS") nextAction = "Complete business verification documents";
  else if (kyb.status === "SUBMITTED") nextAction = "Wait for business verification review";
  else if (kyb.status === "UNDER_REVIEW") nextAction = "Wait for business verification review";
  else if (kyb.status === "ADDITIONAL_INFORMATION_REQUIRED") nextAction = "Provide additional information for business verification";
  else if (kyb.status === "APPROVED") nextAction = "Your business is verified";
  else if (kyb.status === "REJECTED") nextAction = "Resubmit business verification";
  else if (kyb.status === "EXPIRED") nextAction = "Renew business verification";
  else if (kyb.status === "SUSPENDED") nextAction = "Contact support to restore business access";

  return {
    emailVerified: true, // Assume verified if user has a session
    phoneVerified: false,
    mfaEnrolled: hasMfa,
    businessProfileComplete: !!businessProfile,
    kybStatus: kyb?.status ?? null,
    kybApplication: kyb,
    hasMembership,
    nextAction,
  };
}
