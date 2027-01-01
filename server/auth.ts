import crypto from 'crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import type { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';

const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
let projectId = 'gen-lang-client-0844518176';
if (fs.existsSync(configPath)) {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as { projectId?: string };
    if (parsed.projectId && parsed.projectId !== 'remixed-project-id') {
      projectId = parsed.projectId;
    }
  } catch {
    // Use fallback project ID
  }
}

const adminApp = getApps().length ? getApps()[0] : initializeApp({ projectId });
const adminAuth = getAuth(adminApp);

function resolveMediaTicketSecret(): string {
  const fromEnv = process.env.MEDIA_SIGNING_SECRET?.trim();
  if (fromEnv) return fromEnv;
  const dataDir = path.resolve(process.cwd(), '.nexus-data');
  const secretFile = path.join(dataDir, '.media-secret');
  try {
    if (fs.existsSync(secretFile)) {
      const existing = fs.readFileSync(secretFile, 'utf-8').trim();
      if (/^[a-f0-9]{32,}$/i.test(existing)) return existing;
    }
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretFile, generated, { encoding: 'utf-8', mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const MEDIA_TICKET_SECRET = resolveMediaTicketSecret();

export interface AuthenticatedRequest extends Request {
  userUid?: string;
  userEmail?: string;
  youtubeAccessToken?: string;
}

export function issueMediaTicket(uid: string, ttlMs = 30 * 60_000): { ticket: string; expiresAt: number } {
  const safeUid = uid.replace(/[^a-zA-Z0-9_-]/g, '');
  const expiresAt = Date.now() + ttlMs;
  const payload = `${safeUid}.${expiresAt}`;
  const sig = crypto.createHmac('sha256', MEDIA_TICKET_SECRET).update(payload).digest('hex');
  return { ticket: `${payload}.${sig}`, expiresAt };
}

export function verifyMediaTicket(ticket: string): { valid: boolean; uid?: string } {
  const parts = ticket.split('.');
  if (parts.length !== 3) return { valid: false };
  const [uid, expStr, sigHex] = parts;
  const expMs = Number(expStr);
  if (!uid || !Number.isFinite(expMs) || expMs < Date.now() || !/^[a-f0-9]{64}$/i.test(sigHex)) {
    return { valid: false };
  }
  const expectedHex = crypto.createHmac('sha256', MEDIA_TICKET_SECRET).update(`${uid}.${expStr}`).digest('hex');
  const a = Buffer.from(sigHex, 'hex');
  const b = Buffer.from(expectedHex, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false };
  }
  return { valid: true, uid };
}

export async function requireFirebaseAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const idTokenHeader = req.header('X-Firebase-Id-Token');
  const authHeader = req.header('Authorization');
  const token =
    idTokenHeader ||
    (authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '');

  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please sign in with Google.' });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email_verified) {
      res.status(403).json({ error: 'Verified email required for command center operations.' });
      return;
    }
    req.userUid = decoded.uid;
    req.userEmail = decoded.email || '';

    const ytToken = req.header('X-YouTube-Access-Token');
    if (ytToken && ytToken.trim().length > 10) {
      req.youtubeAccessToken = ytToken.trim();
    }
    next();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid session token';
    res.status(401).json({ error: `Session verification failed: ${message}` });
  }
}

export async function requireFirebaseAuthOrMediaTicket(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const ticket = typeof req.query.mt === 'string' ? req.query.mt.trim() : '';
  if (ticket) {
    const check = verifyMediaTicket(ticket);
    if (check.valid) {
      req.userUid = check.uid;
      next();
      return;
    }
  }
  await requireFirebaseAuth(req, res, next);
}
