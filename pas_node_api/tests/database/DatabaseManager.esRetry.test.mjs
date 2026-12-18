import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const http = require("node:http");

// Background ES reconnect (DatabaseManager._scheduleEsRetry and friends).
// Same module mocks as DatabaseManager.test.mjs; ES-only network configs.

// ── Mock config ─────────────────────────
const configPath = require.resolve("../../src/config");
const mockConfig = {
  databases: {
    sql: { queueLimit: 0 },
    mongo: {},
    elastic: { maxRetries: 1, requestTimeoutMs: 1000 },
    elastic_tiktok: { maxRetries: 1, requestTimeoutMs: 1000 },
  },
};
require.cache[configPath] = { id: configPath, filename: configPath, loaded: true, exports: mockConfig };

// ── Mock logger ─────────────────────────
const loggerPath = require.resolve("../../src/logger");
const childLog = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
require.cache[loggerPath] = {
  id: loggerPath, filename: loggerPath, loaded: true,
  exports: { createChild: vi.fn(() => childLog) },
};

// ── Mock @elastic/elasticsearch ─────────
const elasticPath = require.resolve("@elastic/elasticsearch");
const esClient = {
  ping: vi.fn(async () => {}),
  info: vi.fn(async () => ({ version: { number: "9.5.5" } })),
  search: vi.fn(),
  close: vi.fn(async () => {}),
};
let clientsCreated = 0;
function FakeClient(opts) { clientsCreated += 1; this._opts = opts; Object.assign(this, esClient); }
require.cache[elasticPath] = {
  id: elasticPath, filename: elasticPath, loaded: true,
  exports: { Client: FakeClient },
};

const sutPath = require.resolve("../../src/database/DatabaseManager");
function freshSut() {
  delete require.cache[sutPath];
  return require(sutPath);
}

const esOnly = (node = "http://127.0.0.1:64301") => ({
  enabled: true,
  database: { elastic: { enabled: true, node, index: "idx" } },
});
const refused = () => Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:64301"), { code: "ECONNREFUSED" });
const warnsMatching = (text) => childLog.warn.mock.calls.filter(([msg]) => String(msg).includes(text)).length;

let dm;
let agentDestroy;

beforeEach(() => {
  vi.useFakeTimers();
  childLog.info.mockClear(); childLog.warn.mockClear(); childLog.error.mockClear();
  esClient.ping.mockReset().mockResolvedValue();
  esClient.info.mockReset().mockResolvedValue({ version: { number: "9.5.5" } });
  esClient.close.mockReset().mockResolvedValue();
  clientsCreated = 0;
  delete mockConfig.databases.elastic.startupRetry;
  agentDestroy = vi.spyOn(http.Agent.prototype, "destroy");
  dm = freshSut();
});

afterEach(async () => {
  await dm.disconnectAll();
  agentDestroy.mockRestore();
  vi.useRealTimers();
});

describe("DatabaseManager > background ES retry", () => {
  it("does nothing when ES is reachable at startup", async () => {
    await dm.connectAll({ facebook: esOnly() });
    expect(dm.getElastic("facebook")).toBeTruthy();
    expect(dm._esRetryTimer).toBeNull();
    expect(dm._esRetryPending.size).toBe(0);
    expect(warnsMatching("will keep retrying")).toBe(0);
  });

  it("ES down at startup → reconnects on the first retry after 10s", async () => {
    esClient.ping.mockRejectedValueOnce(refused());
    await dm.connectAll({ facebook: esOnly() });

    expect(dm.getElastic("facebook")).toBeNull();
    expect(warnsMatching("will keep retrying")).toBe(1);

    await vi.advanceTimersByTimeAsync(9999);
    expect(dm.getElastic("facebook")).toBeNull();
    expect(esClient.ping).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    const es = dm.getElastic("facebook");
    expect(es).toBeTruthy();
    expect(es.indexName).toBe("idx");
    expect(childLog.info).toHaveBeenCalledWith(expect.stringContaining("connected after background retry #1"));
    expect(dm._esRetryPending.size).toBe(0);
    expect(dm._esRetryTimer).toBeNull();
  });

  it("closes the client and destroys its socket agent on every failed attempt (no leak)", async () => {
    esClient.ping.mockRejectedValue(refused());
    await dm.connectAll({ facebook: esOnly() }); // failure 1
    await vi.advanceTimersByTimeAsync(10000);    // failure 2
    await vi.advanceTimersByTimeAsync(20000);    // failure 3

    expect(clientsCreated).toBe(3);
    expect(esClient.close).toHaveBeenCalledTimes(3);
    expect(agentDestroy).toHaveBeenCalledTimes(3);
    expect(dm._esClientCache.size).toBe(0);
  });

  it("backs off 10s → 20s → 40s → then every 60s", async () => {
    esClient.ping.mockRejectedValue(refused());
    await dm.connectAll({ facebook: esOnly() });
    const calls = () => esClient.ping.mock.calls.length;
    expect(calls()).toBe(1);

    await vi.advanceTimersByTimeAsync(10000); expect(calls()).toBe(2);
    await vi.advanceTimersByTimeAsync(19999); expect(calls()).toBe(2);
    await vi.advanceTimersByTimeAsync(1);     expect(calls()).toBe(3);
    await vi.advanceTimersByTimeAsync(40000); expect(calls()).toBe(4);
    await vi.advanceTimersByTimeAsync(59999); expect(calls()).toBe(4);
    await vi.advanceTimersByTimeAsync(1);     expect(calls()).toBe(5);
    await vi.advanceTimersByTimeAsync(60000); expect(calls()).toBe(6);
    await vi.advanceTimersByTimeAsync(60000); expect(calls()).toBe(7);
  });

  it("never runs two attempts at once when ES hangs instead of refusing", async () => {
    esClient.ping.mockRejectedValueOnce(refused());
    await dm.connectAll({ facebook: esOnly() });

    let release;
    esClient.ping.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    await vi.advanceTimersByTimeAsync(10000);
    expect(esClient.ping).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(10 * 60 * 1000); // attempt still hanging
    expect(esClient.ping).toHaveBeenCalledTimes(2);
    expect(dm._esRetryTimer).toBeNull();

    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(dm.getElastic("facebook")).toBeTruthy();
  });

  it("several failed networks on one ES node share a single new client", async () => {
    esClient.ping.mockRejectedValueOnce(refused()).mockRejectedValueOnce(refused());
    await dm.connectAll({ facebook: esOnly(), user_activity: esOnly() });
    expect(dm.getElastic("facebook")).toBeNull();
    expect(dm.getElastic("user_activity")).toBeNull();

    await vi.advanceTimersByTimeAsync(10000);
    expect(dm.getElastic("facebook")).toBeTruthy();
    expect(dm.getElastic("user_activity")).toBeTruthy();
    expect(esClient.ping).toHaveBeenCalledTimes(3); // 2 at startup + 1 on retry
    expect(dm._esClientCache.size).toBe(1);
    expect([...dm._esClientCache.values()][0].refCount).toBe(2);
  });

  it("while a node is down, a round pings it once, not once per network", async () => {
    esClient.ping.mockRejectedValue(refused());
    await dm.connectAll({
      facebook: esOnly("http://a:9200"),
      instagram: esOnly("http://a:9200"),
      youtube: esOnly("http://a:9200"),
      reddit: esOnly("http://b:9200"),
    });
    expect(esClient.ping).toHaveBeenCalledTimes(4); // startup: one per network
    expect(dm._esRetryPending.size).toBe(4);

    await vi.advanceTimersByTimeAsync(10000);
    expect(esClient.ping).toHaveBeenCalledTimes(6); // round 1: node a once + node b once
    expect(warnsMatching("still unreachable")).toBe(2);

    esClient.ping.mockResolvedValue(); // both nodes back
    await vi.advanceTimersByTimeAsync(20000);
    for (const slug of ["facebook", "instagram", "youtube", "reddit"]) expect(dm.getElastic(slug)).toBeTruthy();
    expect(esClient.ping).toHaveBeenCalledTimes(8); // a + b, the other two reuse a's client
    expect(dm._esClientCache.size).toBe(2);
  });

  it("retry does not start until connectAll has finished (no race with startup)", async () => {
    // facebook fails fast; instagram's startup connect is still running 15s later
    esClient.ping.mockRejectedValueOnce(refused());
    let releaseStartup;
    esClient.ping.mockImplementationOnce(() => new Promise((resolve) => { releaseStartup = resolve; }));
    const starting = dm.connectAll({ facebook: esOnly(), instagram: esOnly() });

    await vi.advanceTimersByTimeAsync(15000);
    expect(dm._esRetryTimer).toBeNull();
    expect(esClient.ping).toHaveBeenCalledTimes(2); // no retry yet

    releaseStartup();
    await starting;
    expect(dm._esRetryTimer).not.toBeNull();

    await vi.advanceTimersByTimeAsync(10000);
    expect(dm.getElastic("facebook")).toBeTruthy();
    expect(dm._esClientCache.size).toBe(1); // facebook reused instagram's client
  });

  it("only the networks that failed are retried", async () => {
    esClient.ping.mockRejectedValueOnce(refused()); // facebook fails, instagram (other node) connects
    await dm.connectAll({ facebook: esOnly("http://a:9200"), instagram: esOnly("http://b:9200") });
    expect([...dm._esRetryPending.values()].map((p) => p.slug)).toEqual(["facebook"]);

    const instagramConn = dm.getElastic("instagram");
    await vi.advanceTimersByTimeAsync(10000);
    expect(dm.getElastic("facebook")).toBeTruthy();
    expect(dm.getElastic("instagram")).toBe(instagramConn);
  });

  it("calls reconnect listeners; a throwing listener is logged and does not stop the retry", async () => {
    esClient.ping.mockRejectedValueOnce(refused()).mockRejectedValueOnce(refused());
    const good = vi.fn();
    dm.onElasticReconnected(() => { throw new Error("boom"); });
    dm.onElasticReconnected(good);
    dm.onElasticReconnected("not a function"); // ignored
    await dm.connectAll({ facebook: esOnly(), user_activity: esOnly() });

    await vi.advanceTimersByTimeAsync(10000);
    expect(good).toHaveBeenCalledTimes(2);
    expect(good).toHaveBeenCalledWith("facebook", dm.getElastic("facebook"));
    expect(good).toHaveBeenCalledWith("user_activity", dm.getElastic("user_activity"));
    expect(childLog.error).toHaveBeenCalledWith(expect.stringContaining("reconnect listener failed"), expect.any(Object));
  });

  it("logs the failure on the first retry, then only every 5th retry", async () => {
    esClient.ping.mockRejectedValue(refused());
    await dm.connectAll({ facebook: esOnly() });
    await vi.advanceTimersByTimeAsync(10000 + 20000 + 40000 + 60000 * 7); // retries #1..#10

    expect(esClient.ping).toHaveBeenCalledTimes(11);
    expect(warnsMatching("still unreachable")).toBe(3); // #1, #5, #10
    expect(warnsMatching("will keep retrying")).toBe(1);
  });

  it("disconnectAll stops the retry", async () => {
    esClient.ping.mockRejectedValue(refused());
    await dm.connectAll({ facebook: esOnly() });
    await dm.disconnectAll();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(esClient.ping).toHaveBeenCalledTimes(1);
    expect(dm._esRetryTimer).toBeNull();
    expect(dm._esRetryPending.size).toBe(0);
  });

  it("shutdown during an in-flight attempt discards the new client", async () => {
    esClient.ping.mockRejectedValueOnce(refused());
    const listener = vi.fn();
    dm.onElasticReconnected(listener);
    await dm.connectAll({ facebook: esOnly() });

    let release;
    esClient.ping.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    await vi.advanceTimersByTimeAsync(10000);
    await dm.disconnectAll();
    esClient.close.mockClear();

    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(listener).not.toHaveBeenCalled();
    expect(esClient.close).toHaveBeenCalledTimes(1);
    expect(dm._esClientCache.size).toBe(0);
    expect(dm.getConnections("facebook")).toBeNull();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(esClient.ping).toHaveBeenCalledTimes(2);
  });

  it("off switch: databases.elastic.startupRetry.enabled = false keeps the old behaviour", async () => {
    mockConfig.databases.elastic.startupRetry = { enabled: false };
    esClient.ping.mockRejectedValueOnce(refused());
    await dm.connectAll({ facebook: esOnly() });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(esClient.ping).toHaveBeenCalledTimes(1);
    expect(dm.getElastic("facebook")).toBeNull();
    expect(dm._esRetryPending.size).toBe(0);
    expect(warnsMatching("will keep retrying")).toBe(0);
  });

  it("honours initialDelayMs / maxDelayMs from config", async () => {
    mockConfig.databases.elastic.startupRetry = { initialDelayMs: 1000, maxDelayMs: 2000 };
    esClient.ping.mockRejectedValue(refused());
    await dm.connectAll({ facebook: esOnly() });

    await vi.advanceTimersByTimeAsync(1000); expect(esClient.ping).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000); expect(esClient.ping).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(2000); expect(esClient.ping).toHaveBeenCalledTimes(4);
  });

  it("TikTok ES (elastic_tiktok) is retried through the TikTok adapter", async () => {
    esClient.ping.mockRejectedValueOnce(refused());
    await dm.connectAll({
      tiktok: { enabled: true, database: { elastic_tiktok: { enabled: true, node: "http://tt:9200", index: "tt_idx" } } },
    });
    expect(dm.getElastic("tiktok")).toBeNull();

    await vi.advanceTimersByTimeAsync(10000);
    const es = dm.getElastic("tiktok");
    expect(es).toBeTruthy();
    expect(es.indexName).toBe("tt_idx");
  });

  it("no retry when the ES module is missing (not a connectivity problem)", async () => {
    esClient.ping.mockImplementationOnce(() => { throw Object.assign(new Error("nf"), { code: "MODULE_NOT_FOUND" }); });
    await dm.connectAll({ facebook: esOnly() });
    expect(dm._esRetryPending.size).toBe(0);
    expect(dm._esRetryTimer).toBeNull();
  });
});
