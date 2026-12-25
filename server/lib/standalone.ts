/**
 * What the standalone server assumes when a setting is unset, or set to nothing as a copy of
 * .env.example leaves it. Call before the app is built, which reads the environment once.
 */
export function standaloneDefaults(env: Record<string, string | undefined>): { port: number } {
  // A server started this way is a deployed app unless told otherwise, so the guards of a
  // deployment apply (see isGoogleMode).
  env.NODE_ENV = env.NODE_ENV?.trim() || 'production';
  return { port: Number(env.PORT?.trim() || 3000) };
}
