import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { FileStorage } from "./file.js";

test("createInbox works with relative dataDir paths", async () => {
  const parent = mkdtempSync(join(tmpdir(), "agentwire-rel-"));
  const relativeDir = "./inboxes";
  const previous = process.cwd();
  process.chdir(parent);
  const storage = new FileStorage(relativeDir);
  try {
    await storage.init();
    const { inboxId, secret } = await storage.createInbox();
    assert.match(inboxId, /^[a-f0-9]{24}$/);
    await storage.appendEvent(inboxId, {
      method: "POST",
      headers: {},
      query: {},
      body: { ok: true },
    });
    const peeked = await storage.peekInbox(inboxId, secret);
    assert.equal(peeked.pending, 1);
  } finally {
    process.chdir(previous);
    rmSync(parent, { recursive: true, force: true });
  }
});

test("concurrent appendEvent calls do not lose webhook events", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentwire-file-"));
  const storage = new FileStorage(dir);

  try {
    await storage.init();
    const { inboxId, secret } = await storage.createInbox();

    const bodies = ["a", "b", "c", "d", "e"];
    await Promise.all(
      bodies.map((body) =>
        storage.appendEvent(inboxId, {
          method: "POST",
          headers: {},
          query: {},
          body,
        }),
      ),
    );

    const peeked = await storage.peekInbox(inboxId, secret);
    assert.equal(peeked.pending, bodies.length);
    assert.deepEqual(
      peeked.events.map((event) => event.body).sort(),
      bodies.sort(),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("FileStorage enforces inbox quota and expires stale inboxes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentwire-quota-"));
  const storage = new FileStorage(dir, { maxInboxes: 1, ttlMs: 1_000 });
  try {
    await storage.init();
    const first = await storage.createInbox();
    await assert.rejects(() => storage.createInbox(), /storage quota reached/i);

    const path = join(dir, `${first.inboxId}.json`);
    const record = JSON.parse(readFileSync(path, "utf8"));
    record.createdAt = new Date(Date.now() - 2_000).toISOString();
    writeFileSync(path, JSON.stringify(record), "utf8");

    const second = await storage.createInbox();
    assert.notEqual(second.inboxId, first.inboxId);
    await assert.rejects(() => storage.peekInbox(first.inboxId, first.secret), /Unknown inbox/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
