import "dotenv/config";
import { createApp } from "./app";
import { connectDatabase, disconnectDatabase } from "./src/database";

try {
  await connectDatabase();
  const app = createApp();
  await app.locals.sessionStore.collectionP;
  const port = Number(process.env.PORT || 4001);
  const server = app.listen(port, () => console.log(`ShelfCircle API ready on port ${port}`));
  const close = () => server.close(async () => { await app.locals.sessionStore.close(); await disconnectDatabase(); process.exit(0); });
  process.on("SIGTERM", close); process.on("SIGINT", close);
} catch {
  console.error("ShelfCircle startup failed. Check the isolated database connection, network access, and required environment variables.");
  process.exit(1);
}
