import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { bootstrapDatabase, decryptBundle, exportProviders, importProviders, inspectDatabase, readPassphrase } from "./provider-migration.mjs";

const PASSPHRASE = "correct horse battery staple migration";

function createDb(path, { appVersion = "0.5.59", schemaVersion = 1 } = {}) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE _meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE providerConnections(
      id TEXT PRIMARY KEY, provider TEXT NOT NULL, authType TEXT NOT NULL,
      name TEXT, email TEXT, priority INTEGER, isActive INTEGER DEFAULT 1,
      data TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
    );
    CREATE TABLE providerNodes(
      id TEXT PRIMARY KEY, type TEXT, name TEXT, data TEXT NOT NULL,
      createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
    );
  `);
  db.prepare("INSERT INTO _meta(key, value) VALUES(?, ?)").run("appVersion", appVersion);
  db.prepare("INSERT INTO _meta(key, value) VALUES(?, ?)").run("schemaVersion", String(schemaVersion));
  return db;
}

function insertConnection(db, row) {
  db.prepare(`
    INSERT INTO providerConnections(id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    row.id, row.provider, row.authType, row.name || null, row.email || null, row.priority || 1, 1,
    JSON.stringify(row.data), "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"
  );
}

function insertProviderNode(db, row) {
  db.prepare(`
    INSERT INTO providerNodes(id, type, name, data, createdAt, updatedAt)
    VALUES(?, ?, ?, ?, ?, ?)
  `).run(
    row.id, row.type, row.name, JSON.stringify(row.data),
    "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"
  );
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "9router-provider-migration-"));
  const sourcePath = join(dir, "source.sqlite");
  const targetPath = join(dir, "target.sqlite");
  const bundlePath = join(dir, "providers.enc.json");
  const source = createDb(sourcePath);
  insertConnection(source, {
    id: "codex-local", provider: "codex", authType: "oauth", name: "Codex", email: "owner@example.com",
    data: {
      accessToken: "access-secret", refreshToken: "refresh-secret",
      providerSpecificData: { chatgptAccountId: "workspace-1", proxyPoolId: "local-proxy", connectionProxyEnabled: true },
      lastError: "old error",
    },
  });
  insertProviderNode(source, {
    id: "groq", type: "provider", name: "Groq node", data: { baseUrl: "https://api.groq.com" },
  });
  insertConnection(source, {
    id: "groq-local", provider: "groq", authType: "apikey", name: "Groq",
    data: { apiKey: "api-secret" },
  });
  source.close();
  const target = createDb(targetPath);
  insertConnection(target, {
    id: "remote-only", provider: "openrouter", authType: "apikey", name: "Remote",
    data: { apiKey: "remote-secret" },
  });
  target.close();
  return { dir, sourcePath, targetPath, bundlePath };
}

test("export encrypts credentials and strips local proxy/runtime fields", () => {
  const fx = fixture();
  const result = exportProviders({ dbPath: fx.sourcePath, outPath: fx.bundlePath, passphrase: PASSPHRASE });
  const raw = readFileSync(fx.bundlePath, "utf8");
  assert.equal(raw.includes("access-secret"), false);
  assert.equal(raw.includes("api-secret"), false);
  assert.equal(result.connections, 2);
  const payload = decryptBundle(JSON.parse(raw), PASSPHRASE);
  const codex = JSON.parse(payload.providerConnections.find((row) => row.provider === "codex").data);
  assert.equal(codex.accessToken, "access-secret");
  assert.equal(codex.lastError, undefined);
  assert.equal(codex.providerSpecificData.proxyPoolId, undefined);
  assert.equal(codex.providerSpecificData.connectionProxyEnabled, undefined);
});

test("database readiness validates the 9Router schema without credentials", () => {
  const fx = fixture();
  assert.deepEqual(inspectDatabase(fx.sourcePath), {
    status: "ready", appVersion: "0.5.59", schemaVersion: 1,
  });
});

test("database bootstrap creates the exact provider schema for a fresh instance", () => {
  const dir = mkdtempSync(join(tmpdir(), "9router-provider-bootstrap-"));
  const dbPath = join(dir, "db", "data.sqlite");
  assert.deepEqual(bootstrapDatabase(dbPath, { appVersion: "0.5.59", schemaVersion: 1 }), {
    status: "bootstrapped", appVersion: "0.5.59", schemaVersion: 1,
  });
  assert.equal(inspectDatabase(dbPath).status, "ready");
  const db = new DatabaseSync(dbPath, { readOnly: true });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM providerConnections").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM providerNodes").get().n, 0);
  db.close();
});

test("fresh-instance bootstrap accepts a complete provider import", async () => {
  const fx = fixture();
  const freshPath = join(fx.dir, "fresh", "data.sqlite");
  bootstrapDatabase(freshPath, { appVersion: "0.5.59", schemaVersion: 1 });
  exportProviders({ dbPath: fx.sourcePath, outPath: fx.bundlePath, passphrase: PASSPHRASE });
  const result = await importProviders({
    dbPath: freshPath, bundlePath: fx.bundlePath, passphrase: PASSPHRASE, offlineConfirmed: true,
  });
  assert.equal(result.changes.inserted, 2);
  assert.equal(result.changes.providerNodesUpserted, 1);
  const db = new DatabaseSync(freshPath, { readOnly: true });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM providerConnections").get().n, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM providerNodes").get().n, 1);
  db.close();
});

test("wrong passphrase cannot decrypt bundle", () => {
  const fx = fixture();
  exportProviders({ dbPath: fx.sourcePath, outPath: fx.bundlePath, passphrase: PASSPHRASE });
  assert.throws(
    () => decryptBundle(JSON.parse(readFileSync(fx.bundlePath, "utf8")), "wrong but sufficiently long passphrase"),
    /Unable to decrypt/
  );
});

test("dry run does not modify target", async () => {
  const fx = fixture();
  exportProviders({ dbPath: fx.sourcePath, outPath: fx.bundlePath, passphrase: PASSPHRASE });
  const result = await importProviders({
    dbPath: fx.targetPath, bundlePath: fx.bundlePath, passphrase: PASSPHRASE, dryRun: true,
  });
  assert.equal(result.status, "dry_run");
  const db = new DatabaseSync(fx.targetPath, { readOnly: true });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM providerConnections").get().n, 1);
  db.close();
});

test("merge import preserves remote rows, creates backup, and is idempotent", async () => {
  const fx = fixture();
  const stateDir = join(fx.dir, "state");
  exportProviders({ dbPath: fx.sourcePath, outPath: fx.bundlePath, passphrase: PASSPHRASE });
  const first = await importProviders({
    dbPath: fx.targetPath, bundlePath: fx.bundlePath, passphrase: PASSPHRASE,
    offlineConfirmed: true, stateDir,
  });
  assert.equal(first.status, "imported");
  assert.equal(first.changes.inserted, 2);
  assert.equal(first.changes.providerNodesUpserted, 1);
  assert.ok(first.backupPath);
  const db = new DatabaseSync(fx.targetPath, { readOnly: true });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM providerConnections").get().n, 3);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM providerConnections WHERE id = 'remote-only'").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM providerNodes WHERE id = 'groq'").get().n, 1);
  db.close();
  const second = await importProviders({
    dbPath: fx.targetPath, bundlePath: fx.bundlePath, passphrase: PASSPHRASE,
    offlineConfirmed: true, stateDir,
  });
  assert.equal(second.status, "already_applied");
});

test("identity merge updates a matching OAuth account without duplicating it", async () => {
  const fx = fixture();
  const db = new DatabaseSync(fx.targetPath);
  insertConnection(db, {
    id: "codex-remote", provider: "codex", authType: "oauth", name: "Existing", email: "owner@example.com",
    data: { accessToken: "old", refreshToken: "old-refresh", providerSpecificData: { chatgptAccountId: "workspace-1" } },
  });
  db.close();
  exportProviders({ dbPath: fx.sourcePath, outPath: fx.bundlePath, passphrase: PASSPHRASE });
  const result = await importProviders({
    dbPath: fx.targetPath, bundlePath: fx.bundlePath, passphrase: PASSPHRASE, offlineConfirmed: true,
  });
  assert.equal(result.changes.updated, 1);
  assert.equal(result.changes.inserted, 1);
  const after = new DatabaseSync(fx.targetPath, { readOnly: true });
  const row = after.prepare("SELECT id, data FROM providerConnections WHERE provider = 'codex'").get();
  assert.equal(row.id, "codex-remote");
  assert.equal(JSON.parse(row.data).refreshToken, "refresh-secret");
  assert.equal(after.prepare("SELECT COUNT(*) AS n FROM providerConnections WHERE provider = 'codex'").get().n, 1);
  after.close();
});

test("schema mismatch fails before modifying the target", async () => {
  const fx = fixture();
  exportProviders({ dbPath: fx.sourcePath, outPath: fx.bundlePath, passphrase: PASSPHRASE });
  const db = new DatabaseSync(fx.targetPath);
  db.prepare("UPDATE _meta SET value = '2' WHERE key = 'schemaVersion'").run();
  db.close();
  await assert.rejects(
    importProviders({
      dbPath: fx.targetPath, bundlePath: fx.bundlePath, passphrase: PASSPHRASE, offlineConfirmed: true,
    }),
    /Schema mismatch/
  );
});

test("passphrase files with broad permissions are rejected by the CLI contract", () => {
  const fx = fixture();
  const passphrasePath = join(fx.dir, "passphrase");
  writeFileSync(passphrasePath, PASSPHRASE);
  chmodSync(passphrasePath, 0o644);
  assert.throws(() => readPassphrase(passphrasePath), /chmod 600/);
  chmodSync(passphrasePath, 0o600);
  assert.equal(readPassphrase(passphrasePath), PASSPHRASE);
});
