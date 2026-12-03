// Push transport shared by send-push and walkie-ping: Firebase Cloud
// Messaging (HTTP v1, service-account JWT) for Android and APNs (HTTP/2,
// ES256 JWT) for iPhone. Moved here unchanged from send-push/index.ts; the
// only additions are the 'pushtotalk' push type, an explicit topic, and an
// apns-expiration of 0 ("now or never"), all opt-in through ApnsOpts.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   FCM_SERVICE_ACCOUNT_JSON  the whole service-account .json from Firebase
//   APNS_KEY_ID               10 characters, from the .p8 key's page
//   APNS_TEAM_ID              Apple Team ID
//   APNS_KEY_P8               the .p8 file's contents, BEGIN/END lines included
//   APNS_TOPIC                optional; defaults to the iOS bundle id
//   APNS_HOST                 optional; the sandbox host for development builds

const env = (k: string) => (Deno.env.get(k) ?? '').trim();
const FCM_SA = env('FCM_SERVICE_ACCOUNT_JSON');
const APNS_KEY_ID = env('APNS_KEY_ID');
const APNS_TEAM_ID = env('APNS_TEAM_ID');
const APNS_KEY_P8 = env('APNS_KEY_P8');
export const APNS_TOPIC = env('APNS_TOPIC') || 'com.flyp.social';
const APNS_HOST = env('APNS_HOST') || 'https://api.push.apple.com';

// ── small crypto helpers ──
const enc = new TextEncoder();
const b64url = (data: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof data === 'string' ? enc.encode(data) : new Uint8Array(data);
  let s = ''; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const pemToDer = (pem: string) => {
  const b64 = pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(b64); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
};
async function signJwt(header: object, claims: object, key: CryptoKey, alg: 'RS256' | 'ES256') {
  const input = b64url(JSON.stringify(header)) + '.' + b64url(JSON.stringify(claims));
  const params = alg === 'RS256' ? { name: 'RSASSA-PKCS1-v1_5' } : { name: 'ECDSA', hash: 'SHA-256' };
  const sig = await crypto.subtle.sign(params, key, enc.encode(input));
  return input + '.' + b64url(sig);
}

// ── FCM (Android) ──
let fcmToken: { value: string; exp: number } | null = null;
let fcmProject = '';
async function fcmAccessToken(): Promise<string> {
  if (fcmToken && fcmToken.exp > Date.now() / 1000 + 60) return fcmToken.value;
  const sa = JSON.parse(FCM_SA);
  fcmProject = sa.project_id;
  const key = await crypto.subtle.importKey('pkcs8', pemToDer(sa.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const now = Math.floor(Date.now() / 1000);
  const jwt = await signJwt({ alg: 'RS256', typ: 'JWT' }, {
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: sa.token_uri || 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  }, key, 'RS256');
  const r = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + encodeURIComponent(jwt),
  });
  const t = await r.json();
  if (!r.ok || !t.access_token) throw new Error('fcm oauth: ' + JSON.stringify(t).slice(0, 200));
  fcmToken = { value: t.access_token, exp: now + (t.expires_in || 3600) };
  return fcmToken.value;
}

// true = delivered or retryable; 'dead' = the token is gone, delete it;
// 'skip' = deliberately not sent; anything else = an error to log.
export type Result = true | 'dead' | string;

// `message` is an FCM v1 message without its token.
export async function sendFcm(token: string, message: Record<string, unknown>): Promise<Result> {
  const access = await fcmAccessToken();
  const r = await fetch(`https://fcm.googleapis.com/v1/projects/${fcmProject}/messages:send`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: { token, ...message } }),
  });
  if (r.ok) return true;
  const e = await r.json().catch(() => ({}));
  const code = e?.error?.details?.find((d: { errorCode?: string }) => d.errorCode)?.errorCode || e?.error?.status || String(r.status);
  if (r.status === 404 || code === 'UNREGISTERED' || code === 'NOT_FOUND') return 'dead';
  return 'fcm ' + r.status + ' ' + code;
}

// ── APNs (iPhone) ──
let apnsJwt: { value: string; iat: number } | null = null;
async function apnsBearer(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (apnsJwt && now - apnsJwt.iat < 50 * 60) return apnsJwt.value;   // Apple: refresh within the hour
  const key = await crypto.subtle.importKey('pkcs8', pemToDer(APNS_KEY_P8), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const jwt = await signJwt({ alg: 'ES256', kid: APNS_KEY_ID }, { iss: APNS_TEAM_ID, iat: now }, key, 'ES256');
  apnsJwt = { value: jwt, iat: now };
  return jwt;
}

export type ApnsOpts = {
  pushType?: 'alert' | 'background' | 'voip' | 'pushtotalk';
  priority?: '10' | '5';
  collapseId?: string;
  /** Milliseconds since the epoch; the push is dropped after it. */
  expiresAt?: number;
  /** apns-expiration: 0, deliver now or never (Push to Talk). Wins over expiresAt. */
  expireNow?: boolean;
  /** Overrides the topic; by default the bundle id, or <bundle>.voip for a VoIP push. */
  topic?: string;
};

export async function sendApns(token: string, payload: Record<string, unknown>, o: ApnsOpts = {}): Promise<Result> {
  const headers: Record<string, string> = {
    authorization: 'bearer ' + await apnsBearer(),
    // A VoIP push goes to the app's ".voip" topic (PushKit, 0160).
    'apns-topic': o.topic ?? (o.pushType === 'voip' ? APNS_TOPIC + '.voip' : APNS_TOPIC),
    'apns-push-type': o.pushType ?? 'alert',
    'apns-priority': o.priority ?? '10',
  };
  if (o.collapseId) headers['apns-collapse-id'] = o.collapseId.slice(0, 64);
  if (o.expireNow) headers['apns-expiration'] = '0';
  else if (o.expiresAt) headers['apns-expiration'] = String(Math.floor(o.expiresAt / 1000));
  const r = await fetch(`${APNS_HOST}/3/device/${token}`, { method: 'POST', headers, body: JSON.stringify(payload) });
  if (r.ok) return true;
  const e = await r.json().catch(() => ({}));
  const reason = e?.reason || String(r.status);
  if (r.status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered' || reason === 'DeviceTokenNotForTopic') return 'dead';
  return 'apns ' + r.status + ' ' + reason;
}

export const fcmReady = () => !!FCM_SA;
export const apnsReady = () => !!(APNS_KEY_P8 && APNS_KEY_ID && APNS_TEAM_ID);
