import assert from "node:assert/strict";
import test from "node:test";
import { createApp } from "../src/app.js";
import { call, createMemoryPool, SECRET, tokens, withServer } from "./helpers/fixtures.js";

// Analysis ownership: every analysis has an owner; "clear" removes only your own.

test("analyses are owned: list, read, delete and clear only touch the caller's own", async () => {
  const mem = createMemoryPool();
  const app = createApp({ pool: mem, jwtSecret: SECRET });

  await withServer(app, async (base) => {
    const mine = await (await call(base, "/api/analyses", { token: tokens.p42 })).json();
    assert.deepEqual(mine.analyses.map((a) => a.id), ["an-p42"]);
    assert.equal(mine.analyses[0].mine, true);

    // A patient cannot read a clinician's analysis about another patient or none.
    assert.equal((await call(base, "/api/analyses/an-clin", { token: tokens.p42 })).status, 404);
    assert.equal((await call(base, "/api/analyses/an-clin-31", { token: tokens.p42 })).status, 404);
    assert.equal((await call(base, "/api/analyses?patientId=P-0031", { token: tokens.p42 })).status, 404);

    // A clinician can read a patient's analysis but not delete it.
    const read = await call(base, "/api/analyses/an-p42", { token: tokens.clinician });
    assert.equal(read.status, 200);
    assert.equal((await read.json()).analysis.mine, false);
    assert.equal(
      (await call(base, "/api/analyses/an-p42", { token: tokens.clinician, method: "DELETE" })).status,
      404,
    );

    // A patient's analysis is always about their own record.
    const created = await call(base, "/api/analyses", {
      token: tokens.p42,
      method: "POST",
      body: { fileName: "x.csv", result: { ok: true }, patientId: "P-0031" },
    });
    assert.equal(created.status, 201);
    const createdBody = await created.json();
    assert.equal(createdBody.analysis.patientId, "P-0042");
    assert.equal(createdBody.analysis.ownerId, "demo-patient");

    // Clear mine removes only the caller's analyses.
    const cleared = await call(base, "/api/analyses", { token: tokens.clinician, method: "DELETE" });
    assert.equal((await cleared.json()).deleted, 2);
    assert.deepEqual(mem.db.analyses.map((a) => a.owner_id).sort(), ["demo-patient", "demo-patient"]);
  });
});
