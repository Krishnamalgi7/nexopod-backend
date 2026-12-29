require("dotenv").config();

const http = require("http");
const app = require("./app");
const connectDB = require("./config/db");
const { initializeSocket } = require("./config/socket");
const {
  startPhoneChargingCompletionJob,
} = require("./jobs/completeExpiredPhoneChargingBookings");

const {
  startSupportCleanupJob,
} = require("./jobs/cleanupExpiredSupportRequests");

const PORT = process.env.PORT || 5000;

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  console.error("JWT_SECRET must be configured with at least 32 characters.");
  process.exit(1);
}

const httpServer = http.createServer(app);

initializeSocket(httpServer);

const startServer = async () => {
  try {
    await connectDB();
    startPhoneChargingCompletionJob();
startSupportCleanupJob();

    httpServer.listen(PORT, () => {
      console.log(`NexoPod server running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Server startup failed:", error.message);
    process.exit(1);
  }
};

startServer();
