import "dotenv/config";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from 'hono/logger'
import scraperRouter from "./routers/scraper.router";

const app = new Hono();
app.use(logger())
const clientOrigin = process.env.CLIENT_ORIGIN ?? "http://localhost:3000";
app.use(
  "*",
  cors({
    origin: clientOrigin,
    credentials: true,
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type"],
  })
);

app.get("/", (c) => {
  return c.text("Hello Hono!");
});

app.get("/health", (c) => {
  return c.json({ status: "ok", message: "Server is running" });
});

app.route("/scrape", scraperRouter);

export default {
  port: Number(process.env.PORT) || 3004,
  fetch: app.fetch,
}; 
