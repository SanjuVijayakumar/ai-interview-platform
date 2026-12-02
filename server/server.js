import dotenv from "dotenv";
import mongoose from "mongoose";
import { createApp } from "./app.js";
import connectDB from "./config/db.js";
import { createServerShutdown } from "./config/serverShutdown.js";
import { createTelemetryRecorder } from "./services/aiTelemetry/aiTelemetryRuntime.js";

dotenv.config();

async function startServer() {
  await connectDB();
  const recorder = createTelemetryRecorder({ connection: mongoose.connection });
  const port = process.env.PORT || 5000;
  const server = createApp({ recorder }).listen(port, () => {
    console.log("Server running on http://localhost:" + port);
  });
  const shutdown = createServerShutdown({ server, recorder, disconnect: () => mongoose.disconnect() });
  const stop = () => {
    void shutdown().catch(() => {
      console.error("Backend shutdown failed.");
      process.exit(1);
    });
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  server.once("error", () => {
    console.error("Backend listener failed to start.");
    process.exitCode = 1;
    stop();
  });
}

void startServer().catch(() => {
  console.error("Backend startup failed.");
  process.exit(1);
});
