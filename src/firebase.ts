import { initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
  User,
} from 'firebase/auth';
import {
  doc,
  Firestore,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);

function initResilientFirestore(): Firestore {
  try {
    return initializeFirestore(
      app,
      {
        // Automatically falls back from WebChannel streaming to HTTP long-polling
        // on restricted networks/proxies (e.g., college Wi-Fi) so streams do not hang.
        experimentalAutoDetectLongPolling: true,
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = initResilientFirestore();
export const auth = getAuth(app);

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIREBASE_AUTH_PROVIDERS_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/providers`;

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
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  };
}

export function isFirestoreNetworkError(error: unknown): boolean {
  if (!error) return false;
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code ?? '').toLowerCase()
      : '';
  const msg = (
    error instanceof Error ? error.message : String(error)
  ).toLowerCase();

  if (
    code === 'permission-denied' ||
    msg.includes('missing or insufficient permissions')
  ) {
    return false;
  }

  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    code === 'aborted' ||
    code === 'cancelled' ||
    code === 'failed-precondition' ||
    code === 'resource-exhausted' ||
    msg.includes('webchannel') ||
    msg.includes('client is offline') ||
    msg.includes('network') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('failed to fetch') ||
    msg.includes('transport errored') ||
    msg.includes('could not reach cloud firestore')
  );
}

/**
 * Races a Firestore promise against a bounded timeout so restricted networks
 * that stall WebChannel connections never hang the UI indefinitely.
 */
export async function withFirestoreTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallbackValue: T
): Promise<T> {
  let timerId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race<T>([
      promise,
      new Promise<T>((resolve) => {
        timerId = setTimeout(() => resolve(fallbackValue), timeoutMs);
      }),
    ]);
  } catch (err) {
    if (isFirestoreNetworkError(err)) {
      console.warn('Firestore request timed out or network degraded; using fallback.');
      return fallbackValue;
    }
    throw err;
  } finally {
    if (timerId !== undefined) {
      clearTimeout(timerId);
    }
  }
}

function buildFirestoreErrorInfo(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  return {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo = buildFirestoreErrorInfo(error, operationType, path);
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

/**
 * Safe error handler for real-time onSnapshot listeners:
 * - Never throws synchronously inside Firebase's async observer loop (prevents unhandled errors).
 * - Gracefully warns on WebChannel/network stalls so the UI continues rendering with local/cached data.
 * - Preserves structured FirestoreErrorInfo logging for real permission/rule diagnostics.
 */
export function handleFirestoreSnapshotError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): void {
  if (isFirestoreNetworkError(error)) {
    console.warn(
      `Firestore live sync degraded (${operationType} ${path ?? ''}); rendering fallback state.`
    );
    return;
  }
  const errInfo = buildFirestoreErrorInfo(error, operationType, path);
  console.error('Firestore Error: ', JSON.stringify(errInfo));
}

export async function registerWithEmailPassword(
  email: string,
  password: string,
  displayName: string
): Promise<User> {
  const cred = await createUserWithEmailAndPassword(
    auth,
    email.trim().toLowerCase(),
    password
  );
  if (displayName.trim()) {
    await updateProfile(cred.user, { displayName: displayName.trim() });
  }
  return cred.user;
}

export async function loginWithEmailPassword(
  email: string,
  password: string
): Promise<User> {
  const cred = await signInWithEmailAndPassword(
    auth,
    email.trim().toLowerCase(),
    password
  );
  return cred.user;
}

export async function requestPasswordResetEmail(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim().toLowerCase());
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export function formatAuthError(err: unknown): {
  message: string;
  isProviderDisabled: boolean;
} {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  const rawMessage = err instanceof Error ? err.message : String(err ?? '');

  if (
    code === 'auth/operation-not-allowed' ||
    rawMessage.includes('OPERATION_NOT_ALLOWED') ||
    rawMessage.includes('PASSWORD_LOGIN_DISABLED')
  ) {
    return {
      message:
        'Email/Password sign-in needs to be enabled once in your Firebase Console before creating or signing in to accounts.',
      isProviderDisabled: true,
    };
  }

  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return {
        message: 'Invalid email address or password. Please check your credentials and try again.',
        isProviderDisabled: false,
      };
    case 'auth/email-already-in-use':
      return {
        message:
          'An account with this email already exists. Please sign in or use Forgot Password to reset it.',
        isProviderDisabled: false,
      };
    case 'auth/invalid-email':
      return {
        message: 'Please enter a valid email address.',
        isProviderDisabled: false,
      };
    case 'auth/weak-password':
      return {
        message:
          'Password is too weak. Please use at least 8 characters with letters and numbers.',
        isProviderDisabled: false,
      };
    case 'auth/too-many-requests':
      return {
        message:
          'Too many failed attempts. Please wait a few minutes or use Forgot Password.',
        isProviderDisabled: false,
      };
    case 'auth/user-disabled':
      return {
        message: 'This account has been disabled. Please contact support.',
        isProviderDisabled: false,
      };
    case 'auth/network-request-failed':
      return {
        message: 'Network error. Please check your internet connection and try again.',
        isProviderDisabled: false,
      };
    default: {
      if (rawMessage.startsWith('{') && rawMessage.includes('"operationType"')) {
        return {
          message:
            'Could not access your account data right now. Please refresh and try again.',
          isProviderDisabled: false,
        };
      }
      return {
        message:
          rawMessage && !rawMessage.startsWith('Firebase:')
            ? rawMessage
            : 'Authentication could not be completed. Please try again.',
        isProviderDisabled: false,
      };
    }
  }
}

export function formatFirestoreCheckoutError(
  err: unknown,
  lang: 'en' | 'kn' = 'en'
): string {
  const rawMessage = err instanceof Error ? err.message : String(err ?? '');
  if (!rawMessage) {
    return lang === 'kn'
      ? 'ನಿಮ್ಮ ಆರ್ಡರ್ ಸಲ್ಲಿಸಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ. ದಯವಿಟ್ಟು ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.'
      : 'Could not submit your order. Please try again.';
  }

  // Unwrap structured FirestoreErrorInfo thrown by handleFirestoreError
  if (rawMessage.startsWith('{') && rawMessage.includes('"operationType"')) {
    try {
      const parsed = JSON.parse(rawMessage) as Partial<FirestoreErrorInfo>;
      const innerErr = (parsed.error || '').toLowerCase();
      if (
        innerErr.includes('permission') ||
        innerErr.includes('insufficient')
      ) {
        return lang === 'kn'
          ? 'ಆರ್ಡರ್ ಅನುಮತಿ ಪರಿಶೀಲನೆ ವಿಫಲವಾಗಿದೆ. ದಯವಿಟ್ಟು ನಿಮ್ಮ ಹೆಸರು, 10-ಅಂಕಿಯ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ ಮತ್ತು ವಿಳಾಸವನ್ನು ಪರಿಶೀಲಿಸಿ ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.'
          : 'Unable to save order due to account or field permission verification. Please confirm your sign-in, 10-digit mobile number, and delivery details, then try again.';
      }
      if (isFirestoreNetworkError(new Error(parsed.error || ''))) {
        return lang === 'kn'
          ? 'ನೆಟ್‌ವರ್ಕ್ ಸಂಪರ್ಕ ವಿಳಂಬವಾಗಿದೆ. ದಯವಿಟ್ಟು ಇಂಟರ್ನೆಟ್ ಪರಿಶೀಲಿಸಿ ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.'
          : 'Network connection timed out while saving your order. Please check your connection and try again.';
      }
    } catch {
      // Fall through to generic friendly handling
    }
    return lang === 'kn'
      ? 'ಆರ್ಡರ್ ಉಳಿಸಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ. ದಯವಿಟ್ಟು ಕೆಲವು ಕ್ಷಣಗಳ ನಂತರ ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.'
      : 'Could not save your order right now. Please verify your details and try again.';
  }

  if (isFirestoreNetworkError(err)) {
    return lang === 'kn'
      ? 'ನೆಟ್‌ವರ್ಕ್ ಸಂಪರ್ಕ ವಿಳಂಬವಾಗಿದೆ. ದಯವಿಟ್ಟು ಇಂಟರ್ನೆಟ್ ಪರಿಶೀಲಿಸಿ ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.'
      : 'Network connection timed out while placing your order. Please check your connection and try again.';
  }

  const lower = rawMessage.toLowerCase();
  if (lower.includes('permission') || lower.includes('insufficient')) {
    return lang === 'kn'
      ? 'ಆರ್ಡರ್ ಅನುಮತಿ ಪರಿಶೀಲನೆ ವಿಫಲವಾಗಿದೆ. ದಯವಿಟ್ಟು ನಿಮ್ಮ ಖಾತೆ ಮತ್ತು ವಿವರಗಳನ್ನು ಪರಿಶೀಲಿಸಿ.'
      : 'Order permission check failed. Please verify your signed-in account, mobile number, and delivery details, then try again.';
  }

  return rawMessage;
}

export async function testFirestoreConnection(): Promise<boolean> {
  try {
    return await withFirestoreTimeout(
      getDocFromServer(doc(db, 'test', 'connection')).then(() => true),
      6000,
      false
    );
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('the client is offline')
    ) {
      console.warn(
        'Firestore client appears offline or blocked; rendering with safe fallback.'
      );
    }
    return false;
  }
}
