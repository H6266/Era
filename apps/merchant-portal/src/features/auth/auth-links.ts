export interface PublicAuthLinks {
  termsUrl?: string;
  privacyUrl?: string;
  supportUrl?: string;
}

function validHttpsUrl(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

function validSupportUrl(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  const httpsUrl = validHttpsUrl(value);
  if (httpsUrl) return httpsUrl;

  try {
    const url = new URL(value.trim());
    return url.protocol === "mailto:" && /^[^@\s]+@[^@\s]+$/.test(url.pathname)
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

export function getPublicAuthLinks(): PublicAuthLinks {
  return {
    termsUrl: validHttpsUrl(import.meta.env.VITE_TERMS_URL),
    privacyUrl: validHttpsUrl(import.meta.env.VITE_PRIVACY_URL),
    supportUrl: validSupportUrl(import.meta.env.VITE_SUPPORT_URL),
  };
}
