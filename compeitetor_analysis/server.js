import express from "express";
import config from "config";
import swaggerUi from "swagger-ui-express";
import fs from "fs";
import path from "path";
import { SwaggerAuth } from "./utils/authentication.js";
import { esClient, esServers, checkElasticsearchHealth, closeClients } from "./utils/Elasticsearch.js";
import routes from "./resources/routes/routes.js";
import Logger from "./resources/logs/logger.log.js";
// import { pool, testConnection } from "./resources/database/db.js";
import { connectDB } from "./resources/database/mongodb.js";
import cors from "cors";
import http from "node:http";
import { initSocket } from "./utils/socket.js";
import { initDataReportCron } from "./core/mailer/dataReportCron.js";
import { initKeywordNotifyCron } from "./core/mailer/keywordNotifyCron.js";
import { initSnapshotCron } from "./core/Dashboard/snapshotCron.js";
import { initCompetitorMailCron } from "./core/Competitors/competitorMailCron.js";

const app = express();
app.use(cors({
  origin:"*"
}));
const __dirname = path.resolve();

const swaggerFile = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "resources", "views", "swagger-api-view.json"),
    "utf-8"
  )
);

app.use(
  "/api-docs",
  SwaggerAuth,
  swaggerUi.serve,
  swaggerUi.setup(swaggerFile)
);

// Stash the raw body so the SendGrid webhook can verify its signature.
app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
app.use(express.urlencoded({ extended: true }));
app.use("/public", express.static(path.join(__dirname, "public"), {
  maxAge: "30d",
  immutable: false,
}));
app.use("/api", routes);

// const startServer = async () => {
//   try {
//     Logger.info("Creating websocket instance");
//     const server = http.createServer(app); // Create HTTP server
//     initSocket(server); // Initialize Socket.IO with HTTP server
//     Logger.info("Checking Elasticsearch health...");
//     await checkElasticsearchHealth();
//     Logger.info("Connecting to SQL database...");
//     await testConnection();
//     Logger.info("Connecting to MongoDB...");
//     await connectDB();
//     const PORT = config.get("PORT") || 3000;
//     server.listen(PORT, () => {
//       Logger.info(`Server started at port ${PORT}`);
//     });
//   } catch (error) {
//     Logger.error(`Failed to start server: ${error.message}`);
//     process.exit(1);
//   }
// };

const startServer = async () => {
  try {
    console.log("🚀 Starting server initialization...");

    Logger.info("Creating websocket instance");

    const server = http.createServer(app); // Create HTTP server
    initSocket(server); // Initialize Socket.IO with HTTP server

    Logger.info("Checking Elasticsearch health...");
    console.log("🔍 Checking Elasticsearch health...");
    await checkElasticsearchHealth();
    console.log("✅ Elasticsearch is healthy");

    Logger.info("Connecting to SQL database...");
    // await testConnection();  // disabled during local testing — re-enable when SQL is reachable
    // console.log("✅ SQL database connected");

    Logger.info("Connecting to MongoDB...");
    await connectDB();
    console.log("✅ MongoDB connected");

    const PORT = config.get("PORT") || 3000;

    server.listen(PORT, () => {
      Logger.info(`Server started at port ${PORT}`);
    });

    // Daily data-report cron (03:00 IST). No-op unless config `cron` is true.
    initDataReportCron();

    // Keyword/advertiser notification cron — its OWN switch. No-op unless
    // `keyword_notify_cron` is true AND `keyword_notify_schedule` is set
    // (e.g. "10am" / "15m"). Independent of the data-report `cron` flag.
    initKeywordNotifyCron();

    // Competitor snapshot → alert-evaluation → change-detection chain — its
    // OWN switch (`competitor_snapshot_cron`). No-op unless enabled.
    initSnapshotCron();

    // Competitor-pulse mail pipeline (get-competitors → update-competitors-status
    // → active-competitor-contacts → update-daily-competitors), now in-process.
    // Its OWN switch (`competitor_mail_cron`). No-op unless enabled — safe to
    // deploy alongside the still-existing external crontab during rollout.
    initCompetitorMailCron();
  } catch (error) {
    Logger.error(`Failed to start server: ${error.message}`);
    process.exit(1);
  }
};



startServer();
// CI/CD pipeline test (comment-only change, safe to remove)
