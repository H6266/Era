export type RegistrationPolicySettings =
  | {
      mode: "configured";
      termsPolicyVersion: string;
      privacyPolicyVersion: string;
    }
  | {
      mode: "test";
      termsPolicyVersion: null;
      privacyPolicyVersion: null;
    }
  | {
      mode: "unavailable";
      termsPolicyVersion: null;
      privacyPolicyVersion: null;
    };

export function getRegistrationPolicySettings(
  env: Partial<Pick<
    NodeJS.ProcessEnv,
    | "NODE_ENV"
    | "ERA_ALLOW_UNCONFIGURED_POLICIES"
    | "ERA_TERMS_URL"
    | "ERA_TERMS_VERSION"
    | "ERA_PRIVACY_URL"
    | "ERA_PRIVACY_VERSION"
  >> = process.env
): RegistrationPolicySettings {
  const termsUrl = env.ERA_TERMS_URL?.trim();
  const termsPolicyVersion = env.ERA_TERMS_VERSION?.trim();
  const privacyUrl = env.ERA_PRIVACY_URL?.trim();
  const privacyPolicyVersion = env.ERA_PRIVACY_VERSION?.trim();
  const isHttpsUrl = (value: string | undefined) => {
    if (!value) return false;
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch {
      return false;
    }
  };

  if (
    termsPolicyVersion &&
    privacyPolicyVersion &&
    isHttpsUrl(termsUrl) &&
    isHttpsUrl(privacyUrl)
  ) {
    return {
      mode: "configured",
      termsPolicyVersion,
      privacyPolicyVersion,
    };
  }

  const noPoliciesConfigured =
    !termsUrl && !termsPolicyVersion && !privacyUrl && !privacyPolicyVersion;
  if (
    env.NODE_ENV !== "production" &&
    env.ERA_ALLOW_UNCONFIGURED_POLICIES === "true" &&
    noPoliciesConfigured
  ) {
    return {
      mode: "test",
      termsPolicyVersion: null,
      privacyPolicyVersion: null,
    };
  }

  return {
    mode: "unavailable",
    termsPolicyVersion: null,
    privacyPolicyVersion: null,
  };
}
