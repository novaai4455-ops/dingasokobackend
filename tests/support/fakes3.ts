// Minimal path-style S3 server (PUT/GET/HEAD/DELETE and multipart upload, which large files use) so the real S3 client code runs over real HTTP.
import { createServer, type Server } from "node:http";

export async function startFakeS3(bucket = "test-bucket") {
  const objects = new Map<string, { bytes: Buffer; type: string }>();
  const requests: string[] = [];
  const uploads = new Map<string, { type: string; parts: Map<number, Buffer> }>();
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://x");
    const prefix = `/${bucket}/`;
    if (!url.pathname.startsWith(prefix)) { res.writeHead(404).end(); return; }
    const key = decodeURIComponent(url.pathname.slice(prefix.length));
    requests.push(`${req.method} ${key}`);
    const uploadId = url.searchParams.get("uploadId");
    if (req.method === "POST" && url.searchParams.has("uploads")) {
      const id = `upload-${uploads.size + 1}-${Date.now()}`;
      uploads.set(id, { type: String(req.headers["content-type"] || "application/octet-stream"), parts: new Map() });
      res.writeHead(200, { "Content-Type": "application/xml" }).end(`<?xml version="1.0"?><InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${key}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
    } else if (req.method === "PUT" && uploadId && url.searchParams.has("partNumber")) {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk as Buffer);
      uploads.get(uploadId)?.parts.set(Number(url.searchParams.get("partNumber")), Buffer.concat(chunks));
      res.writeHead(200, { ETag: `"part-${url.searchParams.get("partNumber")}"` }).end();
    } else if (req.method === "POST" && uploadId) {
      for await (const _ of req) { /* drain the completion XML */ }
      const up = uploads.get(uploadId);
      if (!up) { res.writeHead(404).end(); return; }
      const bytes = Buffer.concat([...up.parts.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b));
      objects.set(key, { bytes, type: up.type }); uploads.delete(uploadId);
      res.writeHead(200, { "Content-Type": "application/xml" }).end(`<?xml version="1.0"?><CompleteMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${key}</Key><ETag>"fake"</ETag></CompleteMultipartUploadResult>`);
    } else if (req.method === "DELETE" && uploadId) { uploads.delete(uploadId); res.writeHead(204).end(); }
    else if (req.method === "PUT") {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk as Buffer);
      objects.set(key, { bytes: Buffer.concat(chunks), type: String(req.headers["content-type"] || "application/octet-stream") });
      res.writeHead(200, { ETag: '"fake"' }).end();
    } else if (req.method === "GET" || req.method === "HEAD") {
      const found = objects.get(key);
      if (!found) { res.writeHead(404, { "Content-Type": "application/xml" }).end('<?xml version="1.0"?><Error><Code>NoSuchKey</Code></Error>'); return; }
      res.writeHead(200, { "Content-Type": found.type, "Content-Length": found.bytes.length, ETag: '"fake"' });
      res.end(req.method === "GET" ? found.bytes : undefined);
    } else if (req.method === "DELETE") { objects.delete(key); res.writeHead(204).end(); }
    else res.writeHead(405).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as any).port as number;
  return { objects, requests, endpoint: `http://127.0.0.1:${port}`, bucket, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
