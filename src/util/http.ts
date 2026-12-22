import { createServer, type Server } from "node:http";
import type { Express, NextFunction, Request, RequestHandler, Response } from "express";

/** An error that maps to a specific HTTP status and is safe to show to the caller. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code: string = "error",
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/** Wraps an async handler so that rejections reach the Express error handler. */
export function route(handler: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return (req, res, next) => {
    handler(req, res).catch(next);
  };
}

/** Final error handler: known errors keep their status, anything else is logged and hidden. */
export function errorHandler(name: string) {
  return (error: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    if (res.headersSent) return;
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.code, message: error.message });
      return;
    }
    // Express's body parser marks what the client got wrong, such as broken JSON.
    const { status, expose } = (error ?? {}) as { status?: unknown; expose?: unknown };
    if (typeof status === "number" && status >= 400 && status < 500 && expose === true) {
      res.status(status).json({ error: "bad_request", message: "unreadable request body" });
      return;
    }
    console.error(`[${name}] unhandled error:`, error);
    res.status(500).json({ error: "internal_error", message: "internal server error" });
  };
}

/** Starts an Express app on one loopback address and resolves once it accepts connections. */
export function listen(app: Express, port: number, host = "127.0.0.1"): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => resolve(server));
    server.once("error", (error: NodeJS.ErrnoException) => {
      reject(error.code === "EADDRINUSE" ? new PortInUseError(port) : error);
    });
  });
}

export class PortInUseError extends Error {
  constructor(port: number) {
    super(`port ${port} is already in use; stop the other process or change the port in .env`);
    this.name = "PortInUseError";
  }
}

/**
 * Starts an Express app on every address `localhost` can mean. With only one
 * of them taken, another local program could answer on the other and pass for
 * this one.
 */
export async function listenOnLocalhost(app: Express, port: number): Promise<Server[]> {
  const ipv4 = await listen(app, port);
  try {
    return [ipv4, await listen(app, port, "::1")];
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // This machine has no IPv6, so nobody else can listen there either.
    if (code === "EADDRNOTAVAIL" || code === "EAFNOSUPPORT") return [ipv4];
    await close(ipv4);
    throw error;
  }
}

/** Fails if one of the ports cannot be used, before any slow work depends on it. */
export async function requireFreePorts(ports: readonly number[]): Promise<void> {
  const probe = (port: number, host: string) =>
    new Promise<void>((resolve, reject) => {
      const server = createServer();
      server.once("error", (error: NodeJS.ErrnoException) =>
        // Any other error, such as a machine without IPv6, is not about the port.
        error.code === "EADDRINUSE" ? reject(new PortInUseError(port)) : resolve(),
      );
      server.listen(port, host, () => server.close(() => resolve()));
    });
  for (const port of ports) {
    await probe(port, "127.0.0.1");
    await probe(port, "::1");
  }
}

export function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}
