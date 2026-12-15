import { test } from "node:test";
import assert from "node:assert/strict";
import { connect } from "node:net";

test("Node cannot connect to S3 and receives no storage credentials", async () => {
  assert.ok(process.env.S3_IP, "test requires the concrete MinIO container IP");
  await assert.rejects(new Promise((resolve, reject) => {
    const socket = connect({ host: process.env.S3_IP, port: 9000 });
    socket.setTimeout(500, () => socket.destroy(new Error("timeout")));
    socket.once("connect", () => { socket.destroy(); resolve(); });
    socket.once("error", reject);
  }), "direct S3 connection unexpectedly succeeded");
  for (const name of Object.keys(process.env).filter((name)=>name!=="S3_IP")) {
    assert.ok(!/^(AWS_|S3_|MINIO_|DATABASE_URL$|PGPASSWORD$)/.test(name), `unexpected credential setting: ${name}`);
  }
});
