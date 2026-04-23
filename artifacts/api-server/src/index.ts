import app from "./app";
import { logger } from "./lib/logger";
import { startTrivyWarmer } from "./lib/trivy-warmer";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

// Kick off the Trivy DB warm before binding the port so the download
// has a head start. It is fire-and-forget and never blocks startup.
startTrivyWarmer();

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
});
