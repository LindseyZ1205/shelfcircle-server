import express, { type ErrorRequestHandler } from "express";
import cors from "cors";
import session from "express-session";
import MongoStore from "connect-mongo";
import mongoose from "mongoose";
import { randomBytes } from "node:crypto";
import routes from "./src/routes";
import { HttpError } from "./src/security";
import { openLibraryProvider, type BookProvider } from "./src/openlibrary";

export function createApp(provider: BookProvider = openLibraryProvider()) {
  const app = express();
  const production = process.env.NODE_ENV === "production" || process.env.SERVER_ENV === "production";
  const origins = (process.env.CLIENT_URL || "http://localhost:3014").split(",").map((s) => s.trim()).filter(Boolean);
  const secret = process.env.SESSION_SECRET;
  if (production && (!secret || secret.length < 32)) throw new Error("A strong SESSION_SECRET of at least 32 characters is required");
  if (!process.env.DATABASE_CONNECTION_STRING) throw new Error("DATABASE_CONNECTION_STRING is required");
  app.disable("x-powered-by");
  if (production) app.set("trust proxy", 1);
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    const origin = req.get("origin");
    if (origin && !origins.includes(origin)) return next(new HttpError(403, "This origin is not allowed"));
    // Browser mutations must come from the configured app, not another website.
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.get("sec-fetch-site") === "cross-site" && !origin) return next(new HttpError(403, "An allowed origin is required"));
    next();
  });
  app.use(cors({ origin: origins, credentials: true }));
  app.use(express.json({ limit: "100kb" }));
  const store = MongoStore.create({ mongoUrl: process.env.DATABASE_CONNECTION_STRING, collectionName: "sessions", ttl: 8 * 60 * 60, autoRemove: "native" });
  app.locals.sessionStore = store;
  store.on("error", () => { console.error("Session storage is unavailable"); });
  app.use(session({ name: "shelfcircle.sid", secret: secret || randomBytes(32).toString("hex"), store, resave: false, saveUninitialized: false, cookie: { httpOnly: true, secure: production, sameSite: production ? "none" : "lax", maxAge: 8 * 60 * 60 * 1000 } }));
  const attempts = new Map<string, { start: number; count: number }>();
  app.use("/api/auth", (req, _res, next) => {
    if (req.method !== "POST" || req.path === "/signout") return next();
    const key = req.ip || "unknown", now = Date.now(), old = attempts.get(key);
    const value = old && now - old.start < 15 * 60 * 1000 ? old : { start: now, count: 0 };
    value.count++; attempts.set(key, value);
    if (attempts.size > 10000) for (const [ip, entry] of attempts) if (now - entry.start > 15 * 60 * 1000) attempts.delete(ip);
    if (value.count > 60) return next(new HttpError(429, "Too many sign-in attempts. Please try again later."));
    next();
  });
  const health = (_req: express.Request, res: express.Response) => res.status(mongoose.connection.readyState === 1 ? 200 : 503).json({ app: "ShelfCircle", mongo: mongoose.connection.readyState === 1, database: mongoose.connection.name });
  app.get("/", health); app.get("/health", health); app.get("/api/health", health);
  routes(app, provider);
  app.use((_req, _res, next) => next(new HttpError(404, "Route not found")));
  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof HttpError) return void res.status(error.status).json({ message: error.message });
    if (error?.code === 11000) return void res.status(409).json({ message: "That record already exists" });
    if (error?.name === "ValidationError" || error?.name === "CastError" || error?.type === "entity.parse.failed") return void res.status(400).json({ message: "Please check the values you entered" });
    if (error?.type === "entity.too.large") return void res.status(413).json({ message: "The request is too large" });
    console.error("Request failed", error?.name || "Error");
    res.status(500).json({ message: "The request could not be completed" });
  };
  app.use(errors);
  return app;
}
