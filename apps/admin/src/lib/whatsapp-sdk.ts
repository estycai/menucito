/**
 * Meta's Facebook SDK, loaded only on the Integrations page. Embedded Signup answers with an OAuth
 * `code` and, through a `WA_EMBEDDED_SIGNUP` message, the WABA and phone number ids.
 */

interface FacebookAuthResponse {
  code?: string;
}

interface FacebookLoginResponse {
  status?: string;
  authResponse?: FacebookAuthResponse | null;
}

interface FacebookSdk {
  init(options: { appId: string; autoLogAppEvents: boolean; xfbml: boolean; version: string }): void;
  login(
    callback: (response: FacebookLoginResponse) => void,
    options: {
      config_id: string;
      response_type: string;
      override_default_response_type: boolean;
      extras: { featureType: string; sessionInfoVersion: string };
    },
  ): void;
}

declare global {
  interface Window {
    FB?: FacebookSdk;
    fbAsyncInit?: () => void;
  }
}

const SDK_URL = "https://connect.facebook.net/en_US/sdk.js";

/** The version is only for the SDK loader; the API pins the Graph version it calls. */
const SDK_VERSION = "v23.0";

let sdkPromise: Promise<FacebookSdk> | null = null;

function loadSdk(appId: string): Promise<FacebookSdk> {
  if (window.FB) {
    window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version: SDK_VERSION });
    return Promise.resolve(window.FB);
  }
  if (sdkPromise) return sdkPromise;

  sdkPromise = new Promise<FacebookSdk>((resolve, reject) => {
    window.fbAsyncInit = () => {
      if (!window.FB) {
        reject(new Error("El SDK de Facebook no cargó"));
        return;
      }
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version: SDK_VERSION });
      resolve(window.FB);
    };
    const script = document.createElement("script");
    script.src = SDK_URL;
    script.async = true;
    script.defer = true;
    script.crossOrigin = "anonymous";
    script.onerror = () => reject(new Error("No pudimos cargar el SDK de Facebook"));
    document.body.appendChild(script);
  });
  return sdkPromise;
}

export interface WhatsappSignupResult {
  code: string;
  wabaId: string;
  /** Missing when the coexistence flow only reports the WABA; the API looks it up. */
  phoneNumberId?: string;
  /** The number keeps working in the WhatsApp Business app; any other number may need registration. */
  coexistence: boolean;
}

/** Event of a coexistence onboarding; a number added to the Cloud API ends with plain "FINISH". */
const COEXISTENCE_EVENT = "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING";

interface EmbeddedSignupMessage {
  type?: string;
  event?: string;
  data?: { waba_id?: string; phone_number_id?: string };
}

/** How long to wait for the session message once the login callback returned a code. */
const SESSION_TIMEOUT_MS = 15_000;

/** Meta posts the session info as a JSON string; accept an already parsed object too. */
function parseSignupMessage(data: unknown): EmbeddedSignupMessage | null {
  if (typeof data === "string") {
    try {
      const parsed: unknown = JSON.parse(data);
      return parsed && typeof parsed === "object" ? (parsed as EmbeddedSignupMessage) : null;
    } catch {
      return null;
    }
  }
  return data && typeof data === "object" ? (data as EmbeddedSignupMessage) : null;
}

/** Runs Embedded Signup with coexistence and resolves with what the API needs to connect. */
export async function startWhatsappSignup(appId: string, configId: string): Promise<WhatsappSignupResult> {
  const sdk = await loadSdk(appId);

  return new Promise<WhatsappSignupResult>((resolve, reject) => {
    let code: string | null = null;
    let session: Omit<WhatsappSignupResult, "code"> | null = null;

    let sessionTimer: ReturnType<typeof setTimeout> | undefined;

    function finish() {
      if (!code || !session) return;
      clearTimeout(sessionTimer);
      window.removeEventListener("message", onMessage);
      resolve({ code, ...session });
    }

    function onMessage(event: MessageEvent) {
      const hostname = (() => {
        try {
          return new URL(event.origin).hostname;
        } catch {
          return "";
        }
      })();
      if (!/\.facebook\.com$/.test(hostname)) return;
      const message = parseSignupMessage(event.data);
      if (message?.type !== "WA_EMBEDDED_SIGNUP") return;
      if (message.event === "CANCEL" || message.event === "ERROR") {
        window.removeEventListener("message", onMessage);
        reject(new Error("Cancelaste la conexión con WhatsApp"));
        return;
      }
      // "FINISH" for a new number; coexistence ends with "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING",
      // which may carry only the WABA.
      if (message.event?.startsWith("FINISH") && message.data?.waba_id) {
        session = {
          wabaId: message.data.waba_id,
          phoneNumberId: message.data.phone_number_id || undefined,
          coexistence: message.event === COEXISTENCE_EVENT,
        };
        finish();
      }
    }

    window.addEventListener("message", onMessage);

    sdk.login(
      (response) => {
        code = response.authResponse?.code ?? null;
        if (!code) {
          window.removeEventListener("message", onMessage);
          reject(new Error("Meta no devolvió el código de conexión"));
          return;
        }
        finish();
        // The session message normally arrives before the login callback; never hang on "Conectando…".
        if (!session) {
          sessionTimer = setTimeout(() => {
            window.removeEventListener("message", onMessage);
            reject(new Error("Meta no informó la cuenta de WhatsApp. Probá de nuevo."));
          }, SESSION_TIMEOUT_MS);
        }
      },
      {
        config_id: configId,
        response_type: "code",
        override_default_response_type: true,
        extras: { featureType: "whatsapp_business_app_onboarding", sessionInfoVersion: "3" },
      },
    );
  });
}
