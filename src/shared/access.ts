/** Signing in as DM: what the page and the server say to each other over HTTP. */
export const PASSWORD_LIMITS = { min: 12, max: 128 } as const;        // in code points, after NFKC
/** 'setup': the public address, before the password. */
export type SignInWay = 'code' | 'password' | 'https' | 'setup';
export type Install = 'source' | 'installed' | 'docker';
export type SessionAnswer =
  | {
      signedIn: true; welcome: boolean; hasPassword: boolean; publicUrl: string | null;
      /** This page came through the public address. */
      isPublic: boolean;
      version: string; install: Install;
      /** Best home addresses. Null if unknown. */
      home: { dm: string; table: string } | null;
    }
  | { signedIn: false; reason: 'none' | 'expired'; way: SignInWay; isPublic: boolean; publicUrl: string | null };   // publicUrl only with 'https'
export type JoinRequest = { remember: boolean } & ({ code: string } | { password: string } | { key: string });
export interface PasswordRequest { current: string | null; next: string }   // current null: there is none yet
/** For what gives the whole campaign away or replaces it. The password in force, once more. */
export interface ConfirmRequest { password: string }
/** How long that counts for the device that gave it. */
export const CONFIRM_MS = 5 * 60_000;
export interface SetupRequest { key: string; next: string }
export type AccessError = 'wrong-code' | 'wrong-password' | 'wrong-key' | 'locked' | 'busy' | 'other-way'
  | 'use-https' | 'signed-out' | 'stale' | 'bad-password' | 'save-failed';
/** Body of every refusal below. `retryAfterSec` with 'locked'. */
export interface AccessRefusal { error: AccessError; retryAfterSec?: number }
