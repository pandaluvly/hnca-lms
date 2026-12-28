import "dotenv/config";
import { bootstrap } from "./bootstrap.js";

bootstrap().catch((err) => {
  console.error("Fatal error during bootstrap:", err);
  process.exit(1);
});
