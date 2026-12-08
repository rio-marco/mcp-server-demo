import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

let memoryServer: MongoMemoryServer | null = null;

export async function startTestDatabase(): Promise<string> {
  memoryServer = await MongoMemoryServer.create();
  const uri = memoryServer.getUri("bai_mcp_test");
  await mongoose.connect(uri, { autoIndex: true });
  return uri;
}

export async function stopTestDatabase(): Promise<void> {
  await mongoose.disconnect();
  if (memoryServer) {
    await memoryServer.stop();
    memoryServer = null;
  }
}

export async function clearDatabase(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) return;
  const collections = await db.collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
}
