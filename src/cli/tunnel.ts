import { spawn } from "node:child_process";

export function parseTunnelUrl(line: string): string | undefined {
  let obj: { event?: unknown; type?: unknown; address?: unknown; listen_host?: unknown };
  try {
    obj = JSON.parse(line);
  } catch {
    return undefined;
  }
  const isForward = obj.event === "tcpip-forward" || obj.type === "opened";
  const address = obj.address ?? obj.listen_host;
  if (isForward && typeof address === "string" && address.length > 0) {
    return `https://${address}`;
  }
  return undefined;
}

export interface Tunnel {
  stop: () => void;
}

export function startTunnel(port: number, onUrl: (url: string) => void, onError: (msg: string) => void): Tunnel {
  const proc = spawn(
    "ssh",
    ["-o", "StrictHostKeyChecking=accept-new", "-o", "ServerAliveInterval=30", "-R", `80:localhost:${port}`, "localhost.run", "--", "--output", "json"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let announced = false;
  let buffer = "";
  const scan = (chunk: Buffer) => {
    buffer += chunk.toString();
    let nl: number;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      const url = parseTunnelUrl(line);
      if (url && !announced) {
        announced = true;
        onUrl(url);
      }
    }
  };
  proc.stdout.on("data", scan);
  proc.on("error", (err) => onError(`tunnel unavailable (${err.message}); local receiver still running`));
  proc.on("exit", (code) => {
    if (!announced) onError(`tunnel exited (code ${code}); local receiver still running`);
  });

  return { stop: () => proc.kill() };
}
