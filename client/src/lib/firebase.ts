/** Google sign-in through Firebase Authentication (configured with public VITE_FIREBASE_* values). */
const cfg = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
};
export const googleConfigured = Boolean(cfg.apiKey && cfg.authDomain && cfg.projectId);

export async function googleIdToken(): Promise<string> {
  const { initializeApp, getApps } = await import('firebase/app');
  const { getAuth, GoogleAuthProvider, signInWithPopup } = await import('firebase/auth');
  const app = getApps()[0] ?? initializeApp(cfg);
  const auth = getAuth(app);
  const cred = await signInWithPopup(auth, new GoogleAuthProvider());
  return cred.user.getIdToken();
}
