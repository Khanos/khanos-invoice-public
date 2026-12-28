import "server-only";

import type { NextAuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import { getServerSession } from "next-auth/next";
import { getOrCreateGoogleUser, getUserByEmail, getUserById } from "./db";
import { DbUser } from "@/types/database";

/**
 * NextAuth configuration options
 * - Uses Google OAuth provider
 * - JWT session strategy (no database sessions)
 * - 30-day session duration
 * - Database-driven user authorization
 */
export const authOptions: NextAuthOptions = {
  // Secret for signing tokens - required in production
  secret: process.env.NEXTAUTH_SECRET,

  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
    }),
  ],

  // Use JWT strategy - no database sessions
  session: {
    strategy: "jwt",
    maxAge: 30 * 24 * 60 * 60, // 30 days
  },

  // JWT settings
  jwt: {
    maxAge: 30 * 24 * 60 * 60, // 30 days
  },

  // Custom pages
  pages: {
    signIn: "/login",
    error: "/login", // Redirect errors to login page
  },

  callbacks: {
    /**
     * Sign-in callback - registers verified Google accounts
     * This runs BEFORE a session is created
     * 
     * Authorization flow:
     * 1. Only Google sign-in allowed
     * 2. Google must verify the account email
     * 3. User must be active (is_active = true)
     */
    async signIn({ user, account, profile }) {
      // Only allow Google sign-in
      if (account?.provider !== "google") {
        return false;
      }

      // Use the verified provider identity, never a client-supplied email.
      if (
        !user.email?.trim() ||
        !profile ||
        !("email_verified" in profile) ||
        profile.email_verified !== true ||
        typeof profile.email !== "string" ||
        profile.email.trim().toLowerCase() !== user.email.trim().toLowerCase()
      ) {
        return "/login?error=AccessDenied";
      }

      const dbUser = await getOrCreateGoogleUser(
        user.email,
        user.name?.slice(0, 200) ?? null
      );

      // Database failures deny access; existing disabled accounts stay disabled.
      if (!dbUser) {
        return "/login?error=AccessDenied";
      }

      // User must be active
      if (!dbUser.is_active) {
        return "/login?error=AccessDenied";
      }

      return true;
    },

    /**
     * JWT callback - add user info to the token
     * Enriches token with database user ID and role
     */
    async jwt({ token, user, trigger }) {
      // Only a new Google sign-in may establish a database identity.
      if (user || trigger === "update") {
        const email = user ? user.email : token.email;
        const dbUser = user && email
          ? await getUserByEmail(email)
          : token.userId ? await getUserById(token.userId) : null;
        if (
          dbUser?.is_active && email &&
          (user || dbUser.id === token.userId) &&
          dbUser.email.toLowerCase() === email.toLowerCase()
        ) {
          token.userId = dbUser.id;
          token.role = dbUser.role;
          if (dbUser.name) token.name = dbUser.name;
        } else {
          delete token.userId;
          delete token.role;
        }
      }

      // Always include basic info
      if (user) {
        token.email = user.email;
        token.name = token.name || user.name;
        token.picture = user.image;
      }

      return token;
    },

    /**
     * Session callback - expose user info in the session
     * Makes userId and role available client-side
     */
    async session({ session, token }) {
      if (session.user) {
        session.user.email = token.email as string;
        session.user.name = token.name as string;
        session.user.image = token.picture as string;
        // Add database fields
        session.user.id = token.userId as number | undefined;
        session.user.role = token.role as string | undefined;
      }
      return session;
    },
  },

  debug: false,
  logger: {
    error() {
      console.error("Authentication error");
    },
    warn() {
      console.warn("Authentication warning");
    },
  },
};

/**
 * Helper to get server-side session
 * Use this in Server Components and API routes
 */
export async function getAuth() {
  return getServerSession(authOptions);
}

/**
 * Helper to get the current user's database ID from session
 * Returns null if not authenticated
 */
export async function getCurrentUserId(): Promise<number | null> {
  const user = await getCurrentUser();
  return user?.id ?? null;
}

/** Resolve current authorization from the database, including revoked sessions. */
export async function getCurrentUser(): Promise<DbUser | null> {
  const session = await getAuth();
  const id = session?.user?.id;
  const email = session?.user?.email;
  if (!Number.isSafeInteger(id) || !id || id < 1 || !email) return null;

  const user = await getUserById(id);
  if (!user?.is_active || user.email.toLowerCase() !== email.toLowerCase()) {
    return null;
  }
  return user;
}
