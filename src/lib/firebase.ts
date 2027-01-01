import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  serverTimestamp,
  setDoc,
  type Firestore,
} from 'firebase/firestore';
import type { Auth } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const FIRESTORE_DB_ID =
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
  'ai-studio-6d1a6ce0-9f53-42f6-a681-afb48453aad5';

let firebaseInitError: string | null = null;
let appInstance: ReturnType<typeof initializeApp> | null = null;
let dbInstance: Firestore | null = null;
let authInstance: Auth | null = null;

try {
  appInstance = initializeApp(firebaseConfig);
  dbInstance = getFirestore(appInstance, FIRESTORE_DB_ID);
  authInstance = getAuth(appInstance);
} catch (err) {
  firebaseInitError = err instanceof Error ? err.message : String(err);
  console.error('Firebase client init failed:', err);
}

export function getFirebaseInitError(): string | null {
  return firebaseInitError;
}

export const db = dbInstance as Firestore;
export const auth = authInstance as Auth;

export const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
];

function buildGoogleYouTubeProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of YOUTUBE_SCOPES) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({
    prompt: 'consent',
    include_granted_scopes: 'true',
  });
  return provider;
}

const googleProvider = buildGoogleYouTubeProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: Array<{ providerId?: string | null; email?: string | null }>;
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  if (!dbInstance) return;
  try {
    await getDocFromServer(doc(dbInstance, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Firestore connection failed: client is offline. Check Firebase config.');
    }
  }
}
if (typeof window !== 'undefined' && dbInstance) {
  window.setTimeout(() => {
    void testConnection();
  }, 0);
}

// In-memory YouTube OAuth access token (never stored in localStorage/sessionStorage)
let cachedYouTubeAccessToken: string | null = null;
const ytTokenSubscribers = new Set<(token: string | null) => void>();

function setYouTubeAccessToken(token: string | null): void {
  cachedYouTubeAccessToken = token;
  for (const listener of ytTokenSubscribers) {
    listener(cachedYouTubeAccessToken);
  }
}

export function subscribeYouTubeToken(listener: (token: string | null) => void): () => void {
  ytTokenSubscribers.add(listener);
  listener(cachedYouTubeAccessToken);
  return () => {
    ytTokenSubscribers.delete(listener);
  };
}

export function clearYouTubeAccessToken(): void {
  setYouTubeAccessToken(null);
}

export function getYouTubeAccessToken(): string | null {
  return cachedYouTubeAccessToken;
}

export async function getFirebaseIdToken(): Promise<string | null> {
  if (!authInstance?.currentUser) return null;
  return authInstance.currentUser.getIdToken();
}

export async function ensureUserProfileDoc(user: User): Promise<void> {
  if (!dbInstance) return;
  const path = `users/${user.uid}`;
  try {
    const ref = doc(dbInstance, 'users', user.uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        email: user.email || '',
        displayName: (user.displayName || user.email || 'Operator').slice(0, 120),
        role: user.email === 'quatbqi.p11@gmail.com' ? 'admin' : 'operator',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export function subscribeAuth(
  onChange: (user: User | null, ytToken: string | null) => void,
): () => void {
  if (!authInstance) {
    onChange(null, null);
    return () => {};
  }
  try {
    return onAuthStateChanged(
      authInstance,
      async (user) => {
        if (!user) {
          setYouTubeAccessToken(null);
          onChange(null, null);
          return;
        }
        onChange(user, cachedYouTubeAccessToken);
      },
      (err) => {
        console.error('Firebase auth state error:', err);
        setYouTubeAccessToken(null);
        onChange(null, null);
      },
    );
  } catch (err) {
    console.error('Failed to subscribe auth state:', err);
    onChange(null, null);
    return () => {};
  }
}

function formatGoogleOAuthError(err: unknown): Error {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  const msg = err instanceof Error ? err.message : String(err);

  if (code === 'auth/popup-blocked' || msg.includes('popup-blocked')) {
    return new Error(
      'Trình duyệt đang chặn cửa sổ xác thực Google (Popup Blocked). Hãy cho phép Popup cho ứng dụng này rồi bấm kết nối lại.',
    );
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return new Error(
      'Cửa sổ đăng nhập Google đã bị đóng trước khi cấp quyền YouTube. Vui lòng thử lại và giữ cửa sổ đến khi hoàn tất.',
    );
  }
  if (code === 'auth/unauthorized-domain') {
    return new Error(
      `Tên miền (${window.location.hostname}) chưa được thêm vào Authorized Domains trong Firebase Console Authentication.`,
    );
  }
  return new Error(`Lỗi kết nối Google / YouTube OAuth: ${msg}`);
}

export async function signInWithGoogleAndYouTube(): Promise<{
  user: User;
  accessToken: string | null;
}> {
  if (!authInstance) {
    throw new Error(
      firebaseInitError
        ? `Không thể khởi tạo đăng nhập Google: ${firebaseInitError}`
        : 'Dịch vụ xác thực chưa sẵn sàng. Vui lòng tải lại trang.',
    );
  }
  try {
    const provider = buildGoogleYouTubeProvider();
    const result = await signInWithPopup(authInstance, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const token = credential?.accessToken || null;
    setYouTubeAccessToken(token);
    await ensureUserProfileDoc(result.user);
    return { user: result.user, accessToken: token };
  } catch (err) {
    throw formatGoogleOAuthError(err);
  }
}

export async function refreshYouTubeOAuthToken(): Promise<string | null> {
  if (!authInstance) {
    throw new Error('Dịch vụ xác thực chưa sẵn sàng. Vui lòng tải lại trang.');
  }
  const provider = buildGoogleYouTubeProvider();
  try {
    let result;
    if (authInstance.currentUser) {
      try {
        result = await reauthenticateWithPopup(authInstance.currentUser, provider);
      } catch (reauthErr) {
        const reauthCode =
          typeof reauthErr === 'object' && reauthErr !== null && 'code' in reauthErr
            ? String((reauthErr as { code?: unknown }).code)
            : '';
        if (
          reauthCode === 'auth/popup-blocked' ||
          reauthCode === 'auth/popup-closed-by-user' ||
          reauthCode === 'auth/cancelled-popup-request' ||
          reauthCode === 'auth/unauthorized-domain'
        ) {
          throw reauthErr;
        }
        result = await signInWithPopup(authInstance, provider);
      }
    } else {
      result = await signInWithPopup(authInstance, provider);
    }

    const credential = GoogleAuthProvider.credentialFromResult(result);
    const token = credential?.accessToken || null;
    setYouTubeAccessToken(token);
    if (!token) {
      throw new Error(
        'Google đã đăng nhập thành công nhưng không cấp YouTube Access Token. Hãy tích chọn đầy đủ 4 ô quyền YouTube (upload, readonly, force-ssl, analytics) trên màn hình cấp quyền Google.',
      );
    }
    return token;
  } catch (err) {
    throw formatGoogleOAuthError(err);
  }
}

export async function logoutNexus(): Promise<void> {
  setYouTubeAccessToken(null);
  if (!authInstance) return;
  await signOut(authInstance);
}
