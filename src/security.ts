import { randomBytes, scrypt as derive, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Request } from "express";
import { Users, type User } from "./models";
const scrypt = promisify(derive);
declare module "express-session" { interface SessionData { userId: string } }
export class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
export function string(value: unknown, label: string, max = 500, required = false) {
  if (typeof value !== "string" || (required && !value.trim()) || value.length > max) throw new HttpError(400, `${label} must be ${required ? "nonempty " : ""}text of at most ${max} characters`);
  return value.trim();
}
export function body(req: Request): Record<string, unknown> {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) throw new HttpError(400, "A JSON object is required");
  return req.body;
}
export function parameter(req: Request, key: string) { return string(req.params[key], key, 100, true); }
export async function passwordHash(password: string) {
  const salt = randomBytes(16).toString("hex");
  return `scrypt$${salt}$${(await scrypt(password, salt, 64) as Buffer).toString("hex")}`;
}
export async function verifyPassword(password: string, saved: string) {
  const [kind, salt, hash] = saved.split("$"); if (kind !== "scrypt" || !salt || !hash) return false;
  const actual = await scrypt(password, salt, 64) as Buffer, expected = Buffer.from(hash, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
export async function optionalUser(req: Request) { return req.session.userId ? Users.findById(req.session.userId).lean() : null; }
export async function currentUser(req: Request) { const user = await optionalUser(req); if (!user) throw new HttpError(401, "Please sign in first"); return user; }
export function publicUser(user: User) {
  return { _id: user._id, username: user.username, displayName: user.displayName, bio: user.bio, role: user.role,
    ...(user.role === "READER" ? { readingGoal: user.readingGoal } : {}),
    ...(user.role === "CURATOR" ? { specialty: user.specialty } : {}),
    ...(user.role === "MODERATOR" ? { moderationFocus: user.moderationFocus } : {}), createdAt: user.createdAt };
}
export function privateUser(user: User) { return { ...publicUser(user), email: user.email, phone: user.phone }; }
export async function sessionLogin(req: Request, id: string) {
  await new Promise<void>((resolve, reject) => req.session.regenerate((error) => error ? reject(error) : resolve()));
  req.session.userId = id;
  await new Promise<void>((resolve, reject) => req.session.save((error) => error ? reject(error) : resolve()));
}
