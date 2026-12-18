'use strict';

const path = require('path');
const http = require('http');
const https = require('https');
const config = require('../config');
const logger = require('../logger');
const { createSearchCoalescer } = require('./esSearchCoalescer');
const esCompat = require('./esVersionCompat');

const log = logger.createChild('database-manager');

/**
 * DatabaseManager - Manages per-network database connections.
 *
 * Each network gets its own isolated:
 *   - SQL connection (MySQL/PostgreSQL via connection params)
 *   - MongoDB connection
 *   - Elasticsearch client (shared when pointing to the same node+auth)
 *
 * Connections are established on server startup and shared
 * across requests for that network.
 *
 * If a database is not configured for a network, it is skipped gracefully.
 */
class DatabaseManager {
  constructor() {
    this.connections = new Map(); // networkSlug → { sql, mongo, elastic }
    this._esClientCache = new Map(); // cacheKey → { client, refCount }
    this.initialized = false;

    // Live-checked health (2026-08-18) — see startHealthPing()'s doc comment.
    this._liveHealth = new Map(); // networkSlug → { sql, mongo, elastic: {ok, checkedAt, error} }
    this._healthPingTimer = null;
    this.HEALTH_PING_INTERVAL_MS = 15000;

    // Background ES reconnect (2026-12-18) — see _scheduleEsRetry().
    this._esRetryPending = new Map(); // `${slug}:${dbConfigKey}` → { slug, dbConfigKey, elasticConfig }
    this._esRetryTimer = null;
    this._esRetryRunning = false;
    this._esRetryAttempt = 0;
    this._esRetryGeneration = 0; // bumped on shutdown so an in-flight attempt is discarded
    this._esReconnectListeners = [];
  }

  /**
   * Initialize all database connections for all networks.
   * Called once during server startup.
   *
   * @param {Object} networksConfig - from config/networks.js
   */
  async connectAll(networksConfig) {
    log.info('═══ Initializing Database Connections ═══');

    for (const [slug, networkCfg] of Object.entries(networksConfig)) {
      if (!networkCfg.enabled) {
        log.info(`[${slug}] Network disabled, skipping DB connections`);
        continue;
      }

      const dbConfig = networkCfg.database || {};
      const networkConns = {
        sql: null,
        mongo: null,
        elastic: null,
      };

      // ─── SQL Connection ─────────────────────────────
      if (dbConfig.sql && dbConfig.sql.enabled) {
        try {
          const sqlConn = await this._connectSQL(slug, dbConfig.sql);
          if (sqlConn) {
            networkConns.sql = sqlConn;
            log.info(`[${slug}] ✓ SQL connected → ${dbConfig.sql.host}:${dbConfig.sql.port}/${dbConfig.sql.database}`);
          }
        } catch (err) {
          log.error(`[${slug}] ✗ SQL connection failed`, { error: err.message });
        }
      }

      // ─── MongoDB Connection ─────────────────────────
      if (dbConfig.mongo && dbConfig.mongo.enabled) {
        try {
          const mongoConn = await this._connectMongo(slug, dbConfig.mongo);
          if (mongoConn) {
            networkConns.mongo = mongoConn;
            log.info(`[${slug}] ✓ MongoDB connected → ${dbConfig.mongo.uri}`);
          }
        } catch (err) {
          log.error(`[${slug}] ✗ MongoDB connection failed`, { error: err.message });
        }
      }

      // ─── Elasticsearch Connection ───────────────────
      if (dbConfig.elastic && dbConfig.elastic.enabled) {
        try {
          const elasticConn = await this._connectElastic(slug, dbConfig.elastic);
          if (elasticConn) {
            networkConns.elastic = elasticConn;
            log.info(`[${slug}] ✓ Elasticsearch connected → ${dbConfig.elastic.node}`);
          }
        } catch (err) {
          log.error(`[${slug}] ✗ Elasticsearch connection failed`, { error: err.message });
          this._scheduleEsRetry(slug, 'elastic', dbConfig.elastic);
        }
      }

      if (dbConfig.elastic_tiktok && dbConfig.elastic_tiktok.enabled) {
        try {
          const elasticConn = await this._connectTiktokElastic(slug, dbConfig.elastic_tiktok);
          if (elasticConn) {
            networkConns.elastic = elasticConn;
            log.info(`[${slug}] ✓ Elasticsearch connected → ${dbConfig.elastic_tiktok.node}`);
          }
        } catch (err) {
          log.error(`[${slug}] ✗ Elasticsearch connection failed`, { error: err.message });
          this._scheduleEsRetry(slug, 'elastic_tiktok', dbConfig.elastic_tiktok);
        }
      }

      this.connections.set(slug, networkConns);
    }

    this.initialized = true;
    this._armEsRetryTimer(); // no-op unless an ES connect above failed
    const totalNetworks = this.connections.size;
    const sqlCount = [...this.connections.values()].filter(c => c.sql).length;
    const mongoCount = [...this.connections.values()].filter(c => c.mongo).length;
    const elasticCount = [...this.connections.values()].filter(c => c.elastic).length;
    const sharedEsClients = this._esClientCache.size;

    log.info(`═══ Database Connections Summary ═══`);
    log.info(`Networks: ${totalNetworks} | SQL: ${sqlCount} | MongoDB: ${mongoCount} | Elasticsearch: ${elasticCount} (${sharedEsClients} shared ES client(s))`);

    this.startHealthPing();
  }

  // ─── Live health ping (2026-08-18) ─────────────────────────
  // getHealth() previously reported "connected" forever the moment a
  // connection object was created at startup — it never re-checked. If
  // MySQL/Mongo/ES later actually went down (network blip, credential
  // rotation, server restart, firewall change) the admin Database tab kept
  // showing green "connected" with no way to tell — connections are
  // per-worker pools/clients, not re-validated on every use. This runs a
  // cheap real ping (SELECT 1 / {ping:1} / client.ping()) per connection on
  // an interval and caches the last real result; getHealth() below reads
  // THAT instead of the static existence check.

  async _pingSql(conn) {
    try {
      await conn.query('SELECT 1');
      return { ok: true, checkedAt: Date.now() };
    } catch (err) {
      return { ok: false, checkedAt: Date.now(), error: err.message };
    }
  }

  async _pingMongo(conn) {
    try {
      await conn.db.command({ ping: 1 });
      return { ok: true, checkedAt: Date.now() };
    } catch (err) {
      return { ok: false, checkedAt: Date.now(), error: err.message };
    }
  }

  async _pingElastic(conn) {
    try {
      await conn.client.ping();
      return { ok: true, checkedAt: Date.now() };
    } catch (err) {
      return { ok: false, checkedAt: Date.now(), error: err.message };
    }
  }

  async _pingAllConnections() {
    for (const [slug, conns] of this.connections) {
      const live = this._liveHealth.get(slug) || {};
      const tasks = [];
      if (conns.sql) tasks.push(this._pingSql(conns.sql).then((r) => { live.sql = r; }));
      if (conns.mongo) tasks.push(this._pingMongo(conns.mongo).then((r) => { live.mongo = r; }));
      if (conns.elastic) tasks.push(this._pingElastic(conns.elastic).then((r) => { live.elastic = r; }));
      // eslint-disable-next-line no-await-in-loop
      await Promise.all(tasks);
      this._liveHealth.set(slug, live);
    }
  }

  /** Called automatically at the end of connectAll(); every worker pings its
   * OWN connections (pools/clients are per-process, not shared across
   * workers) — no singleton-owner gating needed, a `SELECT 1`/ping is cheap
   * enough to run on every process independently. */
  startHealthPing() {
    if (this._healthPingTimer) return;
    this._pingAllConnections().catch((e) => log.debug('[health-ping] initial check failed', { error: e.message }));
    this._healthPingTimer = setInterval(() => {
      this._pingAllConnections().catch((e) => log.debug('[health-ping] check failed', { error: e.message }));
    }, this.HEALTH_PING_INTERVAL_MS);
    if (this._healthPingTimer.unref) this._healthPingTimer.unref();
  }

  _connStatus(conn, live) {
    if (!conn) return { status: 'not configured' };
    // No ping has completed yet (right after startup) — optimistic, since
    // connecting successfully at startup already proved reachability once.
    if (!live) return { status: 'connected', type: conn.type, checking: true };
    if (live.ok) return { status: 'connected', type: conn.type, lastCheckedAt: live.checkedAt };
    return { status: 'disconnected', type: conn.type, lastCheckedAt: live.checkedAt, error: live.error };
  }

  // ─── SQL (MySQL2 connection pool) ──────────────────────

  async _connectSQL(slug, sqlConfig) {
    try {
      const mysql = require('mysql2/promise');

      const pool = mysql.createPool({
        host: sqlConfig.host,
        port: sqlConfig.port,
        user: sqlConfig.user,
        password: sqlConfig.password,
        database: sqlConfig.database,
        waitForConnections: true,
        connectionLimit: sqlConfig.poolSize,
        maxIdle: Math.max(1, Math.floor(sqlConfig.poolSize / 2)),   // new line
        queueLimit: config.databases.sql.queueLimit || 0,
        enableKeepAlive: true,
        keepAliveInitialDelay: config.databases.sql.keepAliveInitialDelay || 10000,
        idleTimeout: config.databases.sql.idleTimeout || 60000,
      });

      // Test the connection
      const conn = await pool.getConnection();
      await conn.ping();
      conn.release();

      return {
        type: 'mysql',
        pool,
        query: async (sql, params) => {
          const [rows] = await pool.execute(sql, params);
          return rows;
        },
        getConnection: () => pool.getConnection(),
        close: () => pool.end(),
      };
    } catch (err) {
      // If mysql2 is not installed, provide helpful message
      if (err.code === 'MODULE_NOT_FOUND') {
        log.warn(`[${slug}] mysql2 not installed. Run: npm install mysql2`);
        return null;
      }
      throw err;
    }
  }

  // ─── MongoDB (Mongoose or native driver) ────────────────

  async _connectMongo(slug, mongoConfig) {
    try {
      const { MongoClient } = require('mongodb');

      const uri = mongoConfig.uri;
      const client = new MongoClient(uri, {
        maxPoolSize: mongoConfig.poolSize,
        minPoolSize: config.databases.mongo.minPoolSize || 2,
        serverSelectionTimeoutMS: config.databases.mongo.serverSelectionTimeoutMs || 5000,
        heartbeatFrequencyMS: config.databases.mongo.heartbeatFrequencyMs || 10000,
      });

      await client.connect();
      const db = client.db(mongoConfig.database || slug);

      // Test with a ping
      await db.command({ ping: 1 });

      return {
        type: 'mongodb',
        client,
        db,
        collection: (name) => db.collection(name),
        close: () => client.close(),
      };
    } catch (err) {
      if (err.code === 'MODULE_NOT_FOUND') {
        log.warn(`[${slug}] mongodb driver not installed. Run: npm install mongodb`);
        return null;
      }
      throw err;
    }
  }

  // ─── Shared ES Client Cache ─────────────────────────────
  // Multiple networks pointing to the same ES node+auth share one
  // underlying Client instance to avoid file-descriptor exhaustion.

  /**
   * Build a cache key from the node URL and auth credentials.
   * Networks with identical keys share the same Client.
   */
  _esClientCacheKey(elasticConfig) {
    const node = this._normalizeEsNodes(elasticConfig.node).join(',');
    const user = elasticConfig.auth?.username || '';
    return `${node}|${user}`;
  }

  /**
   * Normalize the configured ES node into an array of clean URLs.
   * Accepts a single string, a comma/space-separated string, or an array —
   * so config can list multiple nodes (coordination is round-robined across
   * them, spreading the coordinating-node CPU off a single overloaded host).
   */
  _normalizeEsNodes(node) {
    const arr = Array.isArray(node) ? node : String(node || '').split(/[,\s]+/);
    return arr.map((u) => String(u).trim().replace(/\/+$/, '')).filter(Boolean);
  }

  /**
   * Create an HTTP/HTTPS agent with bounded connection-pool settings
   * to prevent socket/file-descriptor leaks.
   */
  _createBoundedAgent(nodeUrl, cfgSection = {}) {
    const isHttps = (nodeUrl || '').startsWith('https');
    const AgentClass = isHttps ? https.Agent : http.Agent;
    return new AgentClass({
      keepAlive: true,
      keepAliveMsecs: 30000,   // send TCP keep-alive probes every 30s
      // One client is shared by every network that points at the same ES node.
      // With all networks on one cluster, an "All networks" search alone sends
      // ~12 parallel requests, so the old fixed 15 sockets queued requests
      // behind slow ones and caused per-network timeouts. Config-driven now.
      maxSockets: cfgSection.maxSockets || 100,
      maxFreeSockets: cfgSection.maxFreeSockets || 20,
      timeout: 60000,          // socket inactivity timeout 60s
    });
  }

  /**
   * Get or create a shared ES Client for the given config.
   * Returns the raw Client instance (shared — do NOT close per-network).
   */
  async _getOrCreateEsClient(slug, elasticConfig, dbConfigKey) {
    const es = require('@elastic/elasticsearch');
    const { Client } = es;
    // Client v9 always sends `compatible-with=9` headers. They are not needed on ES 9.5 and ES 8
    // (TikTok's cluster) rejects them (HTTP 400). Send plain application/json on every connection
    // instead — exactly what client 7.x sent before. ES 8 and ES 9 both accept it.
    const plainJsonTransport = es.Transport
      ? class PlainJsonTransport extends es.Transport {
        constructor(opts) {
          super({
            ...opts,
            // ES 6.x responses carry no `x-elastic-product` header; skip that check so 6.x connects.
            productCheck: null,
            vendoredHeaders: {
              jsonContentType: 'application/json',
              ndjsonContentType: 'application/x-ndjson',
              accept: 'application/json, text/plain',
            },
          });
        }
      }
      : null;
    // Node-http connection class: `HttpConnection` in client v8/v9, `Connection` in v7.
    // Never pass undefined — the client would fail with "this.Connection is not a constructor".
    const HttpConnection = es.HttpConnection || es.Connection;
    const cacheKey = this._esClientCacheKey(elasticConfig);

    // Re-use existing client for the same node+auth
    if (this._esClientCache.has(cacheKey)) {
      const cached = this._esClientCache.get(cacheKey);
      cached.refCount++;
      log.info(`[${slug}] Reusing shared ES client for ${elasticConfig.node} (refCount=${cached.refCount})`);
      return { client: cached.client, esMajor: cached.esMajor, search: cached.search };
    }

    // Resolve config section for timeouts
    const cfgSection = config.databases[dbConfigKey] || config.databases.elastic;

    // Support one OR many nodes. With >1, the client round-robins every
    // request's coordinating node across them, so coordination/reduce load is
    // shared instead of pinning a single host (e.g. the master/app-facing node).
    const nodes = this._normalizeEsNodes(elasticConfig.node);
    const agent = this._createBoundedAgent(nodes[0], cfgSection);
    const clientOptions = {
      ...(nodes.length > 1 ? { nodes } : { node: nodes[0] }),
      maxRetries: cfgSection.maxRetries || 3,
      requestTimeout: cfgSection.requestTimeoutMs || 30000,
      sniffOnStart: false,
      // Client v8+/9 defaults to an undici connection that ignores Node agents;
      // HttpConnection keeps the bounded HTTP agent (limits open sockets / FDs).
      ...(HttpConnection ? { Connection: HttpConnection } : {}),
      agent: () => agent,
      ...(plainJsonTransport ? { Transport: plainJsonTransport } : {}),
    };
    if (nodes.length > 1) {
      log.info(`[${slug}] Elasticsearch using ${nodes.length} nodes (round-robin): ${nodes.join(', ')}`);
    }

    // Only add auth if username is provided
    if (elasticConfig.auth && elasticConfig.auth.username) {
      clientOptions.auth = {
        username: elasticConfig.auth.username,
        password: elasticConfig.auth.password || ''
      };
    }

    const client = new Client(clientOptions);

    // Simple ping to test connection instead of cluster health
    // which throws kibana read privileges error on v6/v7
    let info;
    try {
      await client.ping();
      info = await client.info();
    } catch (err) {
      // The client is not cached on failure, so nothing else would ever close
      // it. Release it and its socket agent now; otherwise each background
      // retry (_scheduleEsRetry) would leak one client + agent.
      try { await client.close(); } catch (_) { /* already failing */ }
      if (agent && typeof agent.destroy === 'function') agent.destroy();
      throw err;
    }
    const versionNumber = info.version ? info.version.number : null;
    // ES 9 is typeless; esMajor is kept for logging and version-specific checks.
    const esMajor = versionNumber ? parseInt(versionNumber.split('.')[0], 10) : null;
    log.info(`[${slug}] Elasticsearch connection healthy. Version: ${versionNumber || 'Unknown'}`);

    // Identical searches in flight at the same moment share one ES request
    // (no caching — see esSearchCoalescer.js). Shared across every network on
    // this client. Disable with databases.<key>.coalesceSearches=false.
    const rawSearch = (params, options) => client.search(params, options);
    const search = cfgSection.coalesceSearches === false ? rawSearch : createSearchCoalescer(rawSearch);

    this._esClientCache.set(cacheKey, { client, refCount: 1, esMajor, search });
    return { client, esMajor, search };
  }

  // ─── Elasticsearch ──────────────────────────────────────

  async _connectElastic(slug, elasticConfig) {
    try {
      const { client, esMajor, search } = await this._getOrCreateEsClient(slug, elasticConfig, 'elastic');

      // ES 9.x: requests go out unchanged. ES 6.x: esVersionCompat adds the mapping type and
      // rewrites calendar_interval / docvalue formats (see esVersionCompat.js).
      const legacy = esCompat.isLegacy(esMajor);
      const typeCache = new Map();
      if (legacy) log.info(`[${slug}] Elasticsearch ${esMajor}.x — using ES 6.x request compatibility`);
      const indexDoc = (params, options) => (legacy
        ? esCompat.legacyIndex(client, params, options, typeCache)
        : client.index(esCompat.stripType(params), options));

      return {
        type: 'elasticsearch',
        client,
        esMajor,
        indexName: elasticConfig.index,
        // Preserve Elasticsearch transport options (for example requestTimeout)
        // instead of dropping them at this service wrapper boundary.
        get:    (params, options) => (legacy ? esCompat.legacyGet(client, params, options) : client.get(esCompat.stripType(params), options)),
        search: (params, options) => search(legacy ? esCompat.toLegacySearch(params) : esCompat.stripType(params), options),
        analyze:(params, options) => client.indices.analyze(params, options),
        count:  (params, options) => client.count(legacy ? esCompat.toLegacySearch(params) : esCompat.stripType(params), options),
        index: (params, options) => {
          if (!config.compliance?.copyrightVerification?.enabled) return indexDoc(params, options);
          return require('../services/copyrightVerification/status').indexDocument(slug, elasticConfig.index, params, () => this.getSQL(slug))
            .then((guarded) => indexDoc(guarded, options));
        },
        update: (params, options) => (legacy ? esCompat.legacyUpdate(client, params, options, typeCache) : client.update(esCompat.stripType(params), options)),
        delete: (params, options) => (legacy ? esCompat.legacyDelete(client, params, options, typeCache) : client.delete(esCompat.stripType(params), options)),
        bulk:   (params, options) => (legacy
          ? esCompat.toLegacyBulk(client, params, typeCache).then((p) => client.bulk(p, options))
          : client.bulk(params, options)),
        // ES 6.x: PUT /index/_mapping/<type>; ES 7+: typeless (a passed `type` is dropped).
        putMapping: (params, options) => (legacy
          ? esCompat.legacyPutMapping(client, params, options, typeCache)
          : client.indices.putMapping(esCompat.stripType(params), options)),
        close:  () => this._releaseEsClient(elasticConfig),
      };
    } catch (err) {
      if (err.code === 'MODULE_NOT_FOUND') {
        log.warn(`[${slug}] @elastic/elasticsearch not installed. Run: npm install @elastic/elasticsearch`);
        return null;
      }
      throw err;
    }
  }

   // ─── TikTok Elasticsearch ──────────────────────────────────────

  async _connectTiktokElastic(slug, elasticConfig) {
    try {
      const { client, esMajor, search } = await this._getOrCreateEsClient(slug, elasticConfig, 'elastic_tiktok');

      return {
        type: 'elasticsearch',
        client,
        esMajor,
        indexName: elasticConfig.index,
        // Keep the TikTok adapter behavior aligned with the main ES adapter.
        // TikTok's cluster (ES 8) is typeless: a caller-supplied `type` is dropped.
        search: (params, options) => search(esCompat.stripType(params), options),
        analyze:(params, options) => client.indices.analyze(params, options),
        count:  (params, options) => client.count(esCompat.stripType(params), options),
        index:  (params, options) => client.index(esCompat.stripType(params), options),
        update: (params, options) => client.update(esCompat.stripType(params), options),
        delete: (params, options) => client.delete(esCompat.stripType(params), options),
        bulk:   (params, options) => client.bulk(params, options),
        putMapping: (params, options) => client.indices.putMapping(esCompat.stripType(params), options),
        close:  () => this._releaseEsClient(elasticConfig),
      };
    } catch (err) {
      if (err.code === 'MODULE_NOT_FOUND') {
        log.warn(`[${slug}] @elastic/elasticsearch not installed. Run: npm install @elastic/elasticsearch`);
        return null;
      }
      throw err;
    }
  }

  /**
   * Decrement ref-count for a shared ES client and close it when no
   * networks reference it any more.
   */
  async _releaseEsClient(elasticConfig) {
    const cacheKey = this._esClientCacheKey(elasticConfig);
    const cached = this._esClientCache.get(cacheKey);
    if (!cached) return;

    cached.refCount--;
    if (cached.refCount <= 0) {
      this._esClientCache.delete(cacheKey);
      try {
        await cached.client.close();
      } catch (e) {
        log.error('Error closing shared ES client', { error: e.message });
      }
    }
  }

  // ─── Background ES reconnect (2026-12-18) ─────────────────
  // connectAll() connects once. When the server reboots, the API can start a
  // few seconds before Elasticsearch, and the networks that tried first were
  // left with `elastic = null` until the API was restarted by hand (seen on
  // dev 2026-12-18: Facebook missing from every search, user activity not
  // saved). Networks whose ES connect failed at startup are retried here.
  //
  // Safety:
  //  - Runs only for networks that failed; does nothing when ES was up.
  //  - One timer for all pending networks, retried one after another, so the
  //    first success creates the shared client and the rest reuse it.
  //  - The next attempt is scheduled only after the current one finishes
  //    (no overlap even if ES is slow rather than down).
  //  - Backoff initialDelayMs → ×2 → capped at maxDelayMs.
  //  - A failed attempt closes its client (_getOrCreateEsClient), so nothing leaks.
  //  - Logs on the first failure, then every `logEveryAttempts` attempts.
  //  - Timer is unref'd and stopped by disconnectAll().
  //  - Off switch: databases.elastic.startupRetry.enabled = false.

  _esRetrySettings() {
    const s = (config.databases && config.databases.elastic && config.databases.elastic.startupRetry) || {};
    const positive = (v, d) => (Number(v) > 0 ? Number(v) : d);
    return {
      enabled: s.enabled !== false,
      initialDelayMs: positive(s.initialDelayMs, 10000),
      maxDelayMs: positive(s.maxDelayMs, 60000),
      logEveryAttempts: positive(s.logEveryAttempts, 5),
    };
  }

  _scheduleEsRetry(slug, dbConfigKey, elasticConfig) {
    const settings = this._esRetrySettings();
    if (!settings.enabled) return;
    const key = `${slug}:${dbConfigKey}`;
    if (!this._esRetryPending.has(key)) {
      this._esRetryPending.set(key, { slug, dbConfigKey, elasticConfig });
      log.warn(`[${slug}] Elasticsearch unreachable at startup — will keep retrying in the background`);
    }
    // While connectAll() is still running it creates ES clients itself; the
    // retry starts only after it finishes (it arms the timer at the end), so
    // the two never create a client for the same node at the same time.
    if (this.initialized) this._armEsRetryTimer();
  }

  _armEsRetryTimer() {
    if (this._esRetryTimer || this._esRetryRunning || this._esRetryPending.size === 0) return;
    const { initialDelayMs, maxDelayMs } = this._esRetrySettings();
    const delay = Math.min(initialDelayMs * (2 ** Math.min(this._esRetryAttempt, 10)), maxDelayMs);
    this._esRetryTimer = setTimeout(() => {
      this._esRetryTimer = null;
      this._runEsRetry().catch((e) => log.error('[es-retry] unexpected error', { error: e.message }));
    }, delay);
    if (this._esRetryTimer.unref) this._esRetryTimer.unref();
  }

  async _runEsRetry() {
    const generation = this._esRetryGeneration;
    this._esRetryRunning = true;
    this._esRetryAttempt += 1;
    const attempt = this._esRetryAttempt;
    const { logEveryAttempts } = this._esRetrySettings();
    // A failed ping costs several seconds (the client's own maxRetries). When
    // one network fails, others on the same ES node would fail the same way,
    // so they wait for the next round instead of each paying that cost.
    const unreachableNodes = new Set();
    try {
      for (const [key, { slug, dbConfigKey, elasticConfig }] of [...this._esRetryPending]) {
        if (generation !== this._esRetryGeneration) return;
        const nodeKey = this._esClientCacheKey(elasticConfig);
        if (unreachableNodes.has(nodeKey)) continue;
        let conn;
        try {
          conn = dbConfigKey === 'elastic_tiktok'
            ? await this._connectTiktokElastic(slug, elasticConfig)
            : await this._connectElastic(slug, elasticConfig);
        } catch (err) {
          unreachableNodes.add(nodeKey);
          if (attempt === 1 || attempt % logEveryAttempts === 0) {
            log.warn(`[${slug}] Elasticsearch still unreachable (background retry #${attempt})`, { error: err.message });
          }
          continue;
        }

        // Shut down while this attempt was connecting: drop the new client.
        if (generation !== this._esRetryGeneration) {
          if (conn) await conn.close().catch(() => {});
          return;
        }

        this._esRetryPending.delete(key);
        if (!conn) continue; // ES module not installed — nothing to retry

        const conns = this.connections.get(slug);
        if (!conns || conns.elastic) {
          await conn.close().catch(() => {});
          continue;
        }
        conns.elastic = conn;
        log.info(`[${slug}] ✓ Elasticsearch connected after background retry #${attempt} → ${elasticConfig.node}`);

        for (const listener of this._esReconnectListeners) {
          try {
            listener(slug, conn);
          } catch (e) {
            log.error(`[${slug}] ES reconnect listener failed`, { error: e.message });
          }
        }
      }
    } finally {
      if (generation === this._esRetryGeneration) {
        this._esRetryRunning = false;
        this._armEsRetryTimer();
      }
    }
  }

  /**
   * Register a callback for when a network's ES connection is established by
   * the background retry. ServiceRegistry uses it to update the `db` objects
   * it handed to services at startup.
   * @param {(slug: string, elastic: Object) => void} listener
   */
  onElasticReconnected(listener) {
    if (typeof listener === 'function') this._esReconnectListeners.push(listener);
  }

  _stopEsRetry() {
    this._esRetryGeneration += 1;
    if (this._esRetryTimer) clearTimeout(this._esRetryTimer);
    this._esRetryTimer = null;
    this._esRetryPending.clear();
    this._esRetryRunning = false;
    this._esRetryAttempt = 0;
  }

  // ─── Public API ─────────────────────────────────────────

  /**
   * Get all database connections for a specific network.
   * @param {string} slug - e.g., 'facebook'
   * @returns {{ sql, mongo, elastic } | null}
   */
  getConnections(slug) {
    return this.connections.get(slug) || null;
  }

  /**
   * Get SQL connection for a network.
   * @param {string} slug
   * @returns {Object|null}
   */
  getSQL(slug) {
    const conns = this.connections.get(slug);
    return conns?.sql || null;
  }

  /**
   * Get MongoDB connection for a network.
   * @param {string} slug
   * @returns {Object|null}
   */
  getMongo(slug) {
    const conns = this.connections.get(slug);
    return conns?.mongo || null;
  }

  /**
   * Get Elasticsearch client for a network.
   * @param {string} slug
   * @returns {Object|null}
   */
  getElastic(slug) {
    const conns = this.connections.get(slug);
    return conns?.elastic || null;
  }

  /**
   * Get health status of all database connections.
   * @returns {Object}
   */
  getHealth() {
    const health = {};

    for (const [slug, conns] of this.connections) {
      const live = this._liveHealth.get(slug) || {};
      health[slug] = {
        sql: this._connStatus(conns.sql, live.sql),
        mongo: this._connStatus(conns.mongo, live.mongo),
        elastic: this._connStatus(conns.elastic, live.elastic),
      };
    }

    return health;
  }

  /**
   * Gracefully close all database connections.
   */
  async disconnectAll() {
    log.info('Closing all database connections...');
    this._stopEsRetry();

    for (const [slug, conns] of this.connections) {
      try {
        if (conns.sql) {
          await conns.sql.close();
          log.info(`[${slug}] SQL disconnected`);
        }
        if (conns.mongo) {
          await conns.mongo.close();
          log.info(`[${slug}] MongoDB disconnected`);
        }
        if (conns.elastic) {
          await conns.elastic.close();
          log.info(`[${slug}] Elasticsearch disconnected`);
        }
      } catch (err) {
        log.error(`[${slug}] Error closing connections`, { error: err.message });
      }
    }

    // Force-close any remaining shared ES clients
    for (const [key, cached] of this._esClientCache) {
      try {
        await cached.client.close();
      } catch (e) {
        log.error('Error closing remaining shared ES client', { error: e.message });
      }
    }
    this._esClientCache.clear();

    this.connections.clear();
    this.initialized = false;
    log.info('All database connections closed');
  }

  /**
   * Get pool statistics for all database connections (used by metrics/admin).
   * @returns {Object}
   */
  getPoolStats() {
    const stats = {};

    for (const [slug, conns] of this.connections) {
      stats[slug] = {};

      if (conns.sql && conns.sql.pool) {
        const pool = conns.sql.pool.pool;
        stats[slug].sql = {
          status: 'connected',
          type: conns.sql.type,
          // mysql2 pool exposes _allConnections, _freeConnections, _connectionQueue
          totalConnections: pool?._allConnections?.length || 0,
          freeConnections: pool?._freeConnections?.length || 0,
          pendingRequests: pool?._connectionQueue?.length || 0,
        };
      } else {
        stats[slug].sql = { status: 'not configured' };
      }

      if (conns.mongo && conns.mongo.client) {
        stats[slug].mongo = {
          status: 'connected',
          type: conns.mongo.type,
        };
      } else {
        stats[slug].mongo = { status: 'not configured' };
      }

      if (conns.elastic && conns.elastic.client) {
        stats[slug].elastic = {
          status: 'connected',
          type: conns.elastic.type,
        };
      } else {
        stats[slug].elastic = { status: 'not configured' };
      }
    }

    return stats;
  }
}

// Singleton
const databaseManager = new DatabaseManager();

module.exports = databaseManager;
